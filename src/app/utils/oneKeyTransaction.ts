import type { OneKeyAccount } from '@common/utils/getSelectedAccount';
import type { BTCSignTransactionParams } from '@onekeyfe/hd-core';
import * as btc from '@scure/btc-signer';
import {
  btcTransaction,
  getBtcNetworkDefinition,
  type AccountType,
} from '@secretkeylabs/xverse-core';
import { t } from 'i18next';
import { oneKeyPath, unwrap, withOneKey, type OneKeySession } from './oneKey';

type SignOptions = Parameters<btcTransaction.TransactionContext['signTransaction']>[1];
type ContextOptions = Omit<
  Parameters<typeof btcTransaction.createTransactionContext>[0],
  'account' | 'btcPaymentAddressType'
>;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const same = (left: Uint8Array, right: Uint8Array) => btc.utils.compareBytes(left, right) === 0;

function unsupported(): never {
  throw new Error(t('ONEKEY.UNSUPPORTED'));
}
function invalid(): never {
  throw new Error(t('ONEKEY.INVALID'));
}

function getKeys(account: OneKeyAccount) {
  const { native, taproot } = account.btcAddresses;
  if (!native) return invalid();
  const network = getBtcNetworkDefinition(account.network);
  return [native, taproot].map(({ address, publicKey }, index) => {
    const tap = index === 1;
    const key = Buffer.from(publicKey, 'hex');
    const path = btc.bip32Path(oneKeyPath(account.network, account.deviceAccountIndex, tap));
    const payment = tap ? btc.p2tr(key, undefined, network) : btc.p2wpkh(key, network);
    if (payment.address !== address) return invalid();
    return { address, key, tap, path, script: payment.script };
  });
}

type Key = ReturnType<typeof getKeys>[number];

// Ignore derivation hints from dApps. Match the actual prevout and only sign requested indexes.
function getOneKeyInputs(
  tx: btc.Transaction,
  account: OneKeyAccount,
  requests: SignOptions['inputsToSign'],
) {
  const keys = getKeys(account);
  const requested = new Map<number, { address: string; sigHash?: number }>();
  requests?.forEach((request) =>
    request.signingIndexes.forEach((i) => {
      if (!Number.isInteger(i) || i < 0 || i >= tx.inputsLength || requested.has(i)) unsupported();
      requested.set(i, request);
    }),
  );
  if (requests && !requested.size) unsupported();
  return Array.from({ length: tx.inputsLength }, (_, index) => {
    const input = tx.getInput(index);
    if (input.index === undefined || !input.txid) return invalid();
    const prev = input.nonWitnessUtxo?.outputs[input.index];
    const utxo = input.witnessUtxo ?? prev;
    if (!utxo || (prev && (utxo.amount !== prev.amount || !same(utxo.script, prev.script))))
      return invalid();
    const request = requested.get(index);
    const key = keys.find((k) => same(k.script, utxo.script));
    const sign = !requests || !!request;
    if (sign) {
      if (!key || (request && request.address !== key.address)) return invalid();
      const expected = key.tap ? btc.SigHash.DEFAULT : btc.SigHash.ALL;
      if (
        (input.sighashType ?? expected) !== expected ||
        (request?.sigHash ?? expected) !== expected ||
        input.tapLeafScript?.length ||
        input.tapMerkleRoot ||
        input.tapKeySig ||
        input.partialSig?.length ||
        input.finalScriptWitness?.length ||
        input.finalScriptSig?.length ||
        (input.tapInternalKey && !same(input.tapInternalKey, key.key))
      )
        return unsupported();
    }
    return {
      index,
      txid: hex(input.txid),
      vout: input.index,
      sequence: input.sequence ?? btc.DEFAULT_SEQUENCE,
      utxo,
      key: sign ? key : undefined,
    };
  });
}

type Inputs = ReturnType<typeof getOneKeyInputs>;

function output(
  tx: btc.Transaction,
  i: number,
  account: OneKeyAccount,
): BTCSignTransactionParams['outputs'][number] {
  const { script, amount } = tx.getOutput(i);
  if (!script || amount === undefined) return invalid();
  if (script[0] === btc.OP.RETURN) {
    // SignTx always writes a data push after OP_RETURN. Never rewrite a Runestone.
    if (script[1] === 0x5d) throw new Error(t('ONEKEY.RUNESTONE'));
    const [, data, ...rest] = btc.Script.decode(script);
    if (
      amount !== 0n ||
      !(data instanceof Uint8Array) ||
      rest.length ||
      !same(script, btc.Script.encode(['RETURN', data]))
    )
      return unsupported();
    return { script_type: 'PAYTOOPRETURN', amount: '0', op_return_data: hex(data) };
  }
  const address = tx.getOutputAddress(i, getBtcNetworkDefinition(account.network));
  if (!address) return unsupported();
  return { address, amount: amount.toString(), script_type: 'PAYTOADDRESS' };
}

async function previousTransactions(inputs: Inputs, client: ContextOptions['esploraApiProvider']) {
  const hashes = [...new Set(inputs.map((input) => input.txid))];
  return Promise.all(
    hashes.map(async (hash) => {
      const raw = await client.getTransactionHex(hash);
      if (!raw) return invalid();
      const bytes = Buffer.from(raw, 'hex');
      const prev = btc.RawTx.decode(bytes);
      const parsed = btc.Transaction.fromRaw(bytes, {
        allowUnknownOutputs: true,
        allowUnknownInputs: true,
      });
      if (parsed.id !== hash) return invalid();
      inputs
        .filter((input) => input.txid === hash)
        .forEach(({ vout, utxo }) => {
          const actual = prev.outputs[vout];
          if (!actual || actual.amount !== utxo.amount || !same(actual.script, utxo.script))
            invalid();
        });
      return {
        hash,
        version: prev.version,
        lock_time: prev.lockTime,
        inputs: prev.inputs.map((input) => ({
          prev_hash: hex(input.txid),
          prev_index: input.index,
          script_sig: hex(input.finalScriptSig),
          sequence: input.sequence,
        })),
        bin_outputs: prev.outputs.map((o) => ({
          amount: o.amount.toString(),
          script_pubkey: hex(o.script),
        })),
      };
    }),
  );
}

// SignTx handles both payment and Ordinals inputs on models whose SignPsbt only supports Taproot.
async function signOwned(
  tx: btc.Transaction,
  inputs: Inputs,
  account: OneKeyAccount,
  client: ContextOptions['esploraApiProvider'],
) {
  const outputs = Array.from({ length: tx.outputsLength }, (_, i) => output(tx, i, account));
  const refTxs = await previousTransactions(inputs, client);
  return withOneKey(account, async ({ sdk, connectId, deviceId, params, coin }) => {
    const result = unwrap(
      await sdk.btcSignTransaction(connectId, deviceId, {
        ...params,
        coin,
        version: tx.version,
        locktime: tx.lockTime,
        outputs,
        refTxs,
        inputs: inputs.map(({ txid, vout, utxo, sequence, key }) => {
          if (!key) return unsupported();
          return {
            prev_hash: txid,
            prev_index: vout,
            sequence,
            amount: utxo.amount.toString(),
            address_n: key.path,
            script_type: key.tap ? 'SPENDTAPROOT' : 'SPENDWITNESS',
          };
        }),
      }),
    );
    const signed = btc.Transaction.fromRaw(Buffer.from(result.serializedTx, 'hex'), {
      allowUnknownOutputs: true,
    });
    if (!same(signed.unsignedTx, tx.unsignedTx)) return invalid();
    return inputs.map(({ index, key }) => {
      const witness = signed.getInput(index).finalScriptWitness;
      if (
        !key ||
        !witness ||
        (key.tap ? witness.length !== 1 : witness.length !== 2 || !same(witness[1], key.key))
      )
        return invalid();
      if (key.tap ? witness[0].length !== 64 : witness[0].at(-1) !== btc.SigHash.ALL)
        return invalid();
      return { index, key, signature: witness[0] };
    });
  });
}

async function signTaproot(
  tx: btc.Transaction,
  inputs: Inputs,
  account: OneKeyAccount,
  { sdk, connectId, deviceId, deviceType, params, coin }: OneKeySession,
) {
  const { EDeviceType } = await import('@onekeyfe/hd-shared');
  if (
    (deviceType === EDeviceType.Classic1s || deviceType === EDeviceType.ClassicPure) &&
    inputs.some((input) => !input.key)
  )
    unsupported();
  const clean = new btc.Transaction({
    version: tx.version,
    lockTime: tx.lockTime,
    allowUnknownOutputs: true,
  });
  const fingerprint = parseInt(account.fingerprint, 16);
  inputs.forEach(({ txid, vout, sequence, utxo, key }) => {
    clean.addInput({
      txid,
      index: vout,
      sequence,
      witnessUtxo: utxo,
      ...(key && {
        tapInternalKey: key.key,
        tapBip32Derivation: [[key.key, { hashes: [], der: { path: key.path, fingerprint } }]],
      }),
    });
  });
  for (let i = 0; i < tx.outputsLength; i += 1) {
    const { script, amount } = tx.getOutput(i);
    // Pro 2 expects a data push after OP_RETURN and rejects the Runestone OP_13 marker.
    if (
      deviceType === EDeviceType.Pro2 &&
      script?.[0] === btc.OP.RETURN &&
      script[1] === btc.OP.OP_13
    ) {
      throw new Error(t('ONEKEY.PRO2_RUNESTONE'));
    }
    clean.addOutput({ script, amount });
  }
  if (!same(clean.unsignedTx, tx.unsignedTx)) return invalid();
  const result = unwrap(
    await sdk.btcSignPsbt(connectId, deviceId, { ...params, coin, psbt: hex(clean.toPSBT(0)) }),
  );
  const signed = btc.Transaction.fromPSBT(Buffer.from(result.psbt, 'hex'), {
    allowUnknownOutputs: true,
  });
  if (!same(signed.unsignedTx, tx.unsignedTx)) return invalid();
  return inputs.flatMap(({ index, key }) => {
    const { tapKeySig } = signed.getInput(index);
    if (!key) return [];
    if (tapKeySig?.length !== 64) return invalid();
    return [{ index, key, signature: tapKeySig }];
  });
}

function applySignature(tx: btc.Transaction, index: number, key: Key, signature: Uint8Array) {
  if (key.tap) {
    tx.updateInput(index, { tapKeySig: signature });
  } else {
    tx.updateInput(index, { partialSig: [[key.key, signature]] });
  }
}

export class OneKeyTransactionContext extends btcTransaction.TransactionContext {
  constructor(private readonly account: OneKeyAccount, options: ContextOptions) {
    if (!account.btcAddresses.native || account.network !== options.network)
      throw new Error(t('ONEKEY.MISMATCH'));
    // Core 39's AccountType predates OneKey. Keep the device identity and use the
    // public factory only for address/UTXO selection, never its default signers.
    const { paymentAddress, ordinalsAddress } = btcTransaction.createTransactionContext({
      ...options,
      account: { ...account, accountType: account.accountType as AccountType },
      btcPaymentAddressType: 'native',
      masterFingerprint: account.fingerprint,
    });
    paymentAddress.signInputs = unsupported;
    ordinalsAddress.signInputs = unsupported;
    super(options.network, options.esploraApiProvider, paymentAddress, ordinalsAddress);
  }

  override async signTransaction(tx: btc.Transaction, options: SignOptions = {}) {
    const inputs = getOneKeyInputs(tx, this.account, options.inputsToSign);
    const allTaproot = inputs.every(
      ({ utxo }) => utxo.script.length === 34 && utxo.script[0] === 0x51 && utxo.script[1] === 0x20,
    );
    if (!inputs.length || (!allTaproot && inputs.some(({ key }) => !key))) unsupported();
    const signatures = allTaproot
      ? await withOneKey(this.account, (session) => signTaproot(tx, inputs, this.account, session))
      : await signOwned(tx, inputs, this.account, this.btcClient);
    signatures.forEach(({ index, key, signature }) => applySignature(tx, index, key, signature));
  }
}
