import type { OneKeyAccount } from '@common/utils/getSelectedAccount';
import type { CoreApi, Success, UiEvent, Unsuccessful } from '@onekeyfe/hd-core';
import {
  EDeviceType,
  HardwareErrorCode,
  ONEKEY_WEBUSB_FILTER,
  resolveOneKeyUsbDevicePath,
} from '@onekeyfe/hd-shared';
import * as btc from '@scure/btc-signer';
import {
  getBtcNetworkDefinition,
  MessageSigningProtocols,
  type NetworkType,
  type SignedMessage,
} from '@secretkeylabs/xverse-core';
import { t } from 'i18next';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

export function unwrap<T>(response: Success<T> | Unsuccessful): T {
  if (response.success) return response.payload;
  switch (Number(response.payload.code)) {
    case HardwareErrorCode.DeviceNotOpenedPassphrase:
      throw new Error(t('ONEKEY.PASSPHRASE_DISABLED'));
    case HardwareErrorCode.DeviceNotSupportPassphrase:
      throw new Error(t('ONEKEY.NO_PASSPHRASE'));
    case HardwareErrorCode.DeviceCheckDeviceIdError:
    case HardwareErrorCode.WalletSessionInvalid:
    case HardwareErrorCode.DeviceCheckPassphraseStateError:
    case HardwareErrorCode.DeviceCheckUnlockTypeError:
      throw new Error(t('ONEKEY.MISMATCH'));
    case HardwareErrorCode.DeviceInterruptedFromUser:
    case HardwareErrorCode.PinCancelled:
    case HardwareErrorCode.ActionCancelled:
    case HardwareErrorCode.CallQueueActionCancelled:
      throw new Error(t('ONEKEY.CANCELLED'));
    case HardwareErrorCode.DeviceLocked:
    case HardwareErrorCode.DeviceInterruptedFromOutside:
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
  signal: AbortSignal;
  deviceType: string | null;
  connectId: string;
  deviceId: string;
  coin: string;
  params: { passphraseState?: string; useEmptyPassphrase?: boolean; keepSession: boolean };
};

type OneKeyPrompt = {
  kind: 'wallet' | 'usb';
  select: (choice: 'passphrase' | 'attachPin' | 'usb') => void;
  cancel: () => void;
};

// A signing request can originate from any authenticated screen. Never store
// device responses or wallet session tokens in the UI or persisted wallet state.
let showPrompt: ((prompt: OneKeyPrompt | null) => void) | undefined;
let cancelRequest: (() => void) | undefined;

// The WebUSB lock allows one request at a time. Update its notice in place.
const progressId = 'onekey-webusb';
function showProgress(message: string) {
  toast.loading(message, { id: progressId, duration: Infinity });
}

export function useOneKeyPrompt() {
  const [prompt, setPrompt] = useState<OneKeyPrompt | null>(null);
  useEffect(() => {
    showPrompt = setPrompt;
    return () => {
      showPrompt = undefined;
      cancelRequest?.();
    };
  }, []);
  return prompt;
}

async function withDevice<T>(
  network: NetworkType,
  hidden: boolean,
  importing: boolean,
  run: (session: OneKeySession) => Promise<T>,
) {
  // The extension may have more than one request window open.
  return navigator.locks.request('onekey-webusb', { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error(t('ONEKEY.BUSY'));
    const [{ default: sdk }, { UI_EVENT, UI_REQUEST, UI_RESPONSE }] = await Promise.all([
      import('@onekeyfe/hd-common-connect-sdk'),
      import('@onekeyfe/hd-core'),
    ]);
    showProgress(t('ONEKEY.CONNECTING'));
    let connectId: string | undefined;
    let deviceId: string | null = null;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = (message: string) => {
      if (signal.aborted) return;
      controller.abort(new Error(message));
      sdk.cancel(connectId);
    };
    const cancel = () => stop(t('ONEKEY.CANCELLED'));
    const disconnect = (event: USBConnectionEvent) => {
      if (connectId && resolveOneKeyUsbDevicePath(event.device) === connectId) {
        stop(t('ONEKEY.DISCONNECTED'));
      }
    };
    const choose = (kind: OneKeyPrompt['kind']) =>
      new Promise<'passphrase' | 'attachPin' | 'usb'>((resolve, reject) => {
        signal.throwIfAborted();
        if (!showPrompt) throw new Error(t('ONEKEY.CANCELLED'));
        toast.remove(progressId);
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        showPrompt({
          kind,
          select: (choice) => {
            signal.removeEventListener('abort', abort);
            showPrompt?.(null);
            resolve(choice);
          },
          cancel,
        });
      });
    const onUI = (event: UiEvent) => {
      if (signal.aborted) return;
      if (event.type === UI_REQUEST.PREVIOUS_ADDRESS_RESULT) {
        if (
          importing &&
          event.payload.device.connectId === connectId &&
          event.payload.method === 'btcGetAddress' &&
          event.payload.data.path?.startsWith("m/84'")
        ) {
          showProgress(t('ONEKEY.ORDINALS_ADDRESS'));
        }
        return;
      }
      if (event.type !== UI_REQUEST.REQUEST_PIN && event.type !== UI_REQUEST.REQUEST_PASSPHRASE)
        return;
      const { device, responseCorrelation } = event.payload;
      if (
        (device.connectId && device.connectId !== connectId) ||
        (deviceId && device.deviceId && device.deviceId !== deviceId)
      ) {
        stop(t('ONEKEY.MISMATCH'));
        return;
      }
      if (event.type === UI_REQUEST.REQUEST_PIN) {
        // Device-only PIN events (including Attach PIN) are notifications.
        if (event.payload.deviceOnly || event.payload.type === 'ButtonRequest_AttachPin') return;
        sdk.uiResponse({
          type: UI_RESPONSE.RECEIVE_PIN,
          ...responseCorrelation,
          payload: '@@ONEKEY_INPUT_PIN_IN_DEVICE',
        });
        return;
      }
      if (!hidden) {
        cancel();
        return;
      }
      const respond = (attachPin: boolean) => {
        showProgress(t(attachPin ? 'ONEKEY.ATTACH_PENDING' : 'ONEKEY.HIDDEN_PENDING'));
        sdk.uiResponse({
          type: UI_RESPONSE.RECEIVE_PASSPHRASE,
          ...responseCorrelation,
          payload: {
            ...(attachPin ? { attachPinOnDevice: true } : { passphraseOnDevice: true }),
            value: '',
            save: false,
          },
        });
      };
      if (device.deviceType === EDeviceType.Pro2 && event.payload.existsAttachPinUser) {
        choose('wallet')
          .then((choice) => {
            if (!signal.aborted) respond(choice === 'attachPin');
          })
          .catch(cancel);
      } else {
        respond(false);
      }
    };
    cancelRequest = cancel;
    window.addEventListener('pagehide', cancel);
    window.addEventListener('hashchange', cancel);
    sdk.on(UI_EVENT, onUI);
    try {
      if (!navigator.usb) throw new Error(t('ONEKEY.DISCONNECTED'));
      navigator.usb.addEventListener('disconnect', disconnect);
      await sdk.init({ env: 'webusb', debug: false, fetchConfig: false });
      signal.throwIfAborted();
      // SDK search skips busy devices. Check grants before probing so an
      // unavailable device never makes another one look like the only choice.
      const granted = importing
        ? []
        : (await navigator.usb.getDevices()).filter((device) =>
            ONEKEY_WEBUSB_FILTER.some(
              ({ vendorId, productId }) =>
                device.vendorId === vendorId && device.productId === productId,
            ),
          );
      const devices = granted.length === 1 ? unwrap(await sdk.searchDevices()) : [];
      if (devices.length !== 1 && !navigator.userActivation.isActive) await choose('usb');
      signal.throwIfAborted();
      const selectDevice = async () => {
        showProgress(t('ONEKEY.SELECT_DEVICE'));
        const access = await sdk.promptWebDeviceAccess();
        if (!access.success && Number(access.payload.code) === HardwareErrorCode.RuntimeError)
          throw new Error(t('ONEKEY.USB_FAILED'));
        return unwrap(access).device;
      };
      const device = devices.length === 1 ? devices[0] : await selectDevice();
      signal.throwIfAborted();
      if (!device?.connectId) throw new Error(t('ONEKEY.DISCONNECTED'));
      connectId = device.connectId;
      deviceId = device.deviceId;
      showProgress(t('ONEKEY.UNLOCK'));
      const session = unwrap(
        await sdk.openWalletSession(connectId, { mode: hidden ? 'select-hidden' : 'standard' }),
      );
      signal.throwIfAborted();
      if (
        !session.deviceId ||
        (deviceId && deviceId !== session.deviceId) ||
        session.walletType !== (hidden ? 'hidden' : 'standard') ||
        (hidden && !session.passphraseState)
      )
        throw new Error(t('ONEKEY.MISMATCH'));
      const params =
        session.walletType === 'hidden'
          ? { passphraseState: session.passphraseState, keepSession: true }
          : { useEmptyPassphrase: true, keepSession: true };
      showProgress(t('ONEKEY.CHECKING'));
      const result = await run({
        sdk,
        signal,
        connectId,
        deviceId: session.deviceId,
        deviceType: device.deviceType,
        coin: network === 'Mainnet' ? 'btc' : 'test',
        params,
      });
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      navigator.usb?.removeEventListener('disconnect', disconnect);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('hashchange', cancel);
      cancelRequest = undefined;
      controller.abort();
      showPrompt?.(null);
      sdk.off(UI_EVENT, onUI);
      toast.remove(progressId);
      await sdk.dispose();
    }
  });
}

async function readKeys(
  { sdk, connectId, deviceId, coin, params, signal }: OneKeySession,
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
  signal.throwIfAborted();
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
    showProgress(t('ONEKEY.PAYMENT_ADDRESS'));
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
    showProgress(t('ONEKEY.REVIEW'));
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
