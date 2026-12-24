import type { Account, BtcPaymentType, NetworkType } from '@secretkeylabs/xverse-core';
import { getAccountAddressDetails } from '@secretkeylabs/xverse-core';

export type OneKeyAccount = Omit<Account, 'accountType'> & {
  accountType: 'onekey';
  network: NetworkType;
  fingerprint: string;
  hidden: boolean;
  deviceAccountIndex: number;
};

export type WalletAccount = Account | OneKeyAccount;

type GetSelectedAccountProps = {
  selectedAccountType: WalletAccount['accountType'];
  selectedAccountIndex: number;
  ledgerAccountsList: Account[];
  keystoneAccountsList: Account[];
  oneKeyAccountsList: OneKeyAccount[];
  softwareAccountsList: Account[];
};

export type AccountWithDetails = WalletAccount & {
  btcAddress: string;
  btcPublicKey: string;
  btcXpub?: string;
  btcAddressType: BtcPaymentType;
  ordinalsAddress: string;
  ordinalsPublicKey: string;
  ordinalsXpub?: string;
};

export function embellishAccountWithDetails(
  account: WalletAccount,
  btcPaymentType: BtcPaymentType,
): AccountWithDetails;
export function embellishAccountWithDetails(
  account: undefined,
  btcPaymentType: BtcPaymentType,
): undefined;
export function embellishAccountWithDetails(
  account: WalletAccount | undefined,
  btcPaymentType: BtcPaymentType,
): AccountWithDetails | undefined {
  if (!account) {
    return undefined;
  }

  if (account.accountType === 'onekey') {
    const { native, taproot } = account.btcAddresses;
    if (!native) throw new Error('OneKey payment address not found');
    return {
      ...account,
      btcAddress: native.address,
      btcPublicKey: native.publicKey,
      btcAddressType: 'native',
      ordinalsAddress: taproot.address,
      ordinalsPublicKey: taproot.publicKey,
    };
  }

  if (account.accountType === 'ledger' || account.accountType === 'keystone') {
    return {
      ...account,
      ...getAccountAddressDetails(account, 'native'),
      btcAddressType: 'native',
      // TODO vic: remove below 2 once we migrate to using Core which returns them in getAccountAddressDetails
      btcXpub: account.btcAddresses.native?.xpub,
      ordinalsXpub: account.btcAddresses.taproot.xpub,
    };
  }

  return {
    ...account,
    ...getAccountAddressDetails(account, btcPaymentType),
    btcAddressType: btcPaymentType,
  };
}

const getSelectedAccount = (props: GetSelectedAccountProps): WalletAccount | undefined => {
  const {
    selectedAccountType,
    selectedAccountIndex,
    ledgerAccountsList,
    keystoneAccountsList,
    oneKeyAccountsList,
    softwareAccountsList,
  } = props;

  const accountList =
    selectedAccountType === 'software'
      ? softwareAccountsList
      : selectedAccountType === 'ledger'
      ? ledgerAccountsList
      : selectedAccountType === 'keystone'
      ? keystoneAccountsList
      : selectedAccountType === 'onekey'
      ? oneKeyAccountsList
      : undefined;

  if (!accountList) {
    return undefined;
  }

  const selectedAccount = accountList.find((account) => account.id === selectedAccountIndex);

  return selectedAccount;
};

export default getSelectedAccount;
