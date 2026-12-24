import type { OneKeyAccount } from '@common/utils/getSelectedAccount';
import type { CoreApi, Success, UiEvent, Unsuccessful } from '@onekeyfe/hd-core';
import { HardwareErrorCode } from '@onekeyfe/hd-shared';
import * as btc from '@scure/btc-signer';
import {
  getBtcNetworkDefinition,
  MessageSigningProtocols,
  type NetworkType,
  type SignedMessage,
} from '@secretkeylabs/xverse-core';
import { t } from 'i18next';
import toast from 'react-hot-toast';

export function unwrap<T>(response: Success<T> | Unsuccessful): T {
  if (response.success) return response.payload;
  switch (Number(response.payload.code)) {
    case HardwareErrorCode.DeviceNotOpenedPassphrase:
      throw new Error(t('ONEKEY.PASSPHRASE_DISABLED'));
    case HardwareErrorCode.WalletSessionInvalid:
    case HardwareErrorCode.DeviceCheckPassphraseStateError:
    case HardwareErrorCode.DeviceCheckUnlockTypeError:
      throw new Error(t('ONEKEY.MISMATCH'));
    case HardwareErrorCode.PinCancelled:
    case HardwareErrorCode.ActionCancelled:
    case HardwareErrorCode.CallQueueActionCancelled:
      throw new Error(t('ONEKEY.CANCELLED'));
    case HardwareErrorCode.WebDevicePromptAccessError:
    case HardwareErrorCode.WebDeviceNotFoundOrNeedsPermission:
    case HardwareErrorCode.DeviceNotFound:
    case HardwareErrorCode.BridgeDeviceDisconnected:
    case HardwareErrorCode.BridgeTimeoutError:
    case HardwareErrorCode.PollingTimeout:
      throw new Error(t('ONEKEY.DISCONNECTED'));
    case HardwareErrorCode.PinInvalid:
    case HardwareErrorCode.PinMismatch:
      throw new Error(t('ONEKEY.INVALID_PIN'));
    case HardwareErrorCode.DeviceBusy:
      throw new Error(t('ONEKEY.BUSY'));
    default:
      throw new Error(response.payload.error);
  }
}

export function oneKeyPath(network: NetworkType, index: number, taproot: boolean) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 0x80000000 || network === 'Regtest') {
    throw new Error(t('ONEKEY.UNSUPPORTED'));
  }
  return `m/${taproot ? 86 : 84}'/${network === 'Mainnet' ? 0 : 1}'/${index}'/0/0`;
}

export type OneKeySession = {
  sdk: CoreApi;
  deviceType: string | null;
  connectId: string;
  deviceId: string;
  coin: string;
  params: { passphraseState?: string; useEmptyPassphrase?: boolean; keepSession: boolean };
};

let active = false;

async function withDevice<T>(
  network: NetworkType,
  hidden: boolean,
  importing: boolean,
  run: (session: OneKeySession) => Promise<T>,
) {
  if (active) throw new Error(t('ONEKEY.BUSY'));
  active = true;
  const notice = toast.loading(t(hidden ? 'ONEKEY.HIDDEN_PENDING' : 'ONEKEY.PENDING'));
  try {
    const [{ default: sdk }, { UI_EVENT, UI_REQUEST, UI_RESPONSE }] = await Promise.all([
      import('@onekeyfe/hd-common-connect-sdk'),
      import('@onekeyfe/hd-core'),
    ]);
    const onUI = (event: UiEvent) => {
      if (event.type === UI_REQUEST.REQUEST_PIN) {
        sdk.uiResponse({ type: UI_RESPONSE.RECEIVE_PIN, payload: '@@ONEKEY_INPUT_PIN_IN_DEVICE' });
      } else if (event.type === UI_REQUEST.REQUEST_PASSPHRASE) {
        sdk.uiResponse({
          type: UI_RESPONSE.RECEIVE_PASSPHRASE,
          payload: { passphraseOnDevice: true, value: '', save: false },
        });
      }
    };
    const cancel = () => sdk.cancel();
    window.addEventListener('pagehide', cancel);
    sdk.on(UI_EVENT, onUI);
    try {
      await sdk.init({ env: 'webusb', debug: false, fetchConfig: false });
      const devices = importing ? [] : unwrap(await sdk.searchDevices());
      const device =
        devices.length === 1 ? devices[0] : unwrap(await sdk.promptWebDeviceAccess()).device;
      const connectId = device?.connectId;
      if (!connectId) throw new Error(t('ONEKEY.DISCONNECTED'));
      const session = unwrap(
        await sdk.openWalletSession(connectId, { mode: hidden ? 'select-hidden' : 'standard' }),
      );
      if (
        session.walletType !== (hidden ? 'hidden' : 'standard') ||
        (session.walletType === 'hidden' && !session.passphraseState)
      ) {
        throw new Error(t('ONEKEY.MISMATCH'));
      }
      const params =
        session.walletType === 'hidden'
          ? { passphraseState: session.passphraseState, keepSession: true }
          : { useEmptyPassphrase: true, keepSession: true };
      return await run({
        sdk,
        connectId,
        deviceId: session.deviceId,
        deviceType: device.deviceType,
        coin: network === 'Mainnet' ? 'btc' : 'test',
        params,
      });
    } finally {
      window.removeEventListener('pagehide', cancel);
      sdk.off(UI_EVENT, onUI);
      await sdk.dispose();
    }
  } finally {
    toast.dismiss(notice);
    active = false;
  }
}

async function readKeys(
  { sdk, connectId, deviceId, coin, params }: OneKeySession,
  network: NetworkType,
  index: number,
) {
  const [payment, ordinals] = unwrap(
    await sdk.btcGetPublicKey(connectId, deviceId, {
      ...params,
      bundle: [false, true].map((taproot) => ({
        path: oneKeyPath(network, index, taproot),
        coin,
        showOnOneKey: false,
      })),
    }),
  );
  if (
    payment.root_fingerprint === undefined ||
    payment.root_fingerprint !== ordinals.root_fingerprint
  )
    throw new Error(t('ONEKEY.INVALID'));
  const net = getBtcNetworkDefinition(network);
  const publicKey = payment.node.public_key;
  const internalKey = Buffer.from(ordinals.node.public_key, 'hex').subarray(1);
  const paymentAddress = btc.p2wpkh(Buffer.from(publicKey, 'hex'), net).address;
  const ordinalsAddress = btc.p2tr(internalKey, undefined, net).address;
  if (!paymentAddress || !ordinalsAddress) throw new Error(t('ONEKEY.INVALID'));
  return {
    fingerprint: payment.root_fingerprint.toString(16).padStart(8, '0'),
    native: { address: paymentAddress, publicKey },
    taproot: { address: ordinalsAddress, publicKey: internalKey.toString('hex') },
  };
}

export function importOneKeyAccount(
  network: NetworkType,
  index: number,
  hidden: boolean,
  id: number,
) {
  return withDevice(network, hidden, true, async (session): Promise<OneKeyAccount> => {
    const { sdk, connectId, deviceId, params, coin } = session;
    const { native, taproot, fingerprint } = await readKeys(session, network, index);
    const addresses = unwrap(
      await sdk.btcGetAddress(connectId, deviceId, {
        ...params,
        bundle: [false, true].map((tap) => ({
          coin,
          path: oneKeyPath(network, index, tap),
          showOnOneKey: true,
        })),
      }),
    );
    if (addresses[0].address !== native.address || addresses[1].address !== taproot.address)
      throw new Error(t('ONEKEY.INVALID'));
    return {
      id,
      accountType: 'onekey',
      accountName: `OneKey ${index + 1}`,
      deviceAccountIndex: index,
      network,
      hidden,
      fingerprint,
      masterPubKey: native.publicKey,
      btcAddresses: { native, taproot },
      stxAddress: '',
      stxPublicKey: '',
    };
  });
}

export function withOneKey<T>(account: OneKeyAccount, run: (session: OneKeySession) => Promise<T>) {
  return withDevice(account.network, account.hidden, false, async (session) => {
    const keys = await readKeys(session, account.network, account.deviceAccountIndex);
    const { native, taproot } = account.btcAddresses;
    if (
      account.fingerprint !== keys.fingerprint ||
      !native ||
      native.address !== keys.native.address ||
      native.publicKey !== keys.native.publicKey ||
      taproot.address !== keys.taproot.address ||
      taproot.publicKey !== keys.taproot.publicKey
    )
      throw new Error(t('ONEKEY.MISMATCH'));
    return run(session);
  });
}

export async function signOneKeyMessage(
  account: OneKeyAccount,
  address: string,
  message: string,
  protocol = MessageSigningProtocols.BIP322,
): Promise<SignedMessage> {
  const taproot = account.btcAddresses.taproot.address === address;
  if (!taproot && account.btcAddresses.native?.address !== address)
    throw new Error(t('ONEKEY.MISMATCH'));
  if (
    protocol !== MessageSigningProtocols.BIP322 &&
    (taproot || protocol !== MessageSigningProtocols.ECDSA)
  )
    throw new Error(t('ONEKEY.UNSUPPORTED'));
  return withOneKey(account, async ({ sdk, connectId, deviceId, params, coin }) => {
    const result = unwrap(
      await sdk.btcSignMessage(connectId, deviceId, {
        ...params,
        coin,
        path: oneKeyPath(account.network, account.deviceAccountIndex, taproot),
        messageHex: Buffer.from(message, 'utf8').toString('hex'),
        dAppSignType: protocol === MessageSigningProtocols.BIP322 ? 'bip322-simple' : 'ecdsa',
      }),
    );
    if (result.address !== address || !result.signature) throw new Error(t('ONEKEY.INVALID'));
    return { signature: Buffer.from(result.signature, 'hex').toString('base64'), protocol };
  });
}
