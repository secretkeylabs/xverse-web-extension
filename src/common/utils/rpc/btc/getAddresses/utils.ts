/* eslint-disable import/prefer-default-export */
import type { AccountWithDetails } from '@common/utils/getSelectedAccount';
import { AddressPurpose, AddressType, type Address } from '@sats-connect/core';

const purposeToAddress: Record<AddressPurpose, (account: AccountWithDetails) => Address> = {
  [AddressPurpose.Ordinals]: (a) => ({
    address: a.ordinalsAddress,
    publicKey: a.ordinalsPublicKey,
    purpose: AddressPurpose.Ordinals,
    addressType: AddressType.p2tr,
  }),
  [AddressPurpose.Payment]: (a) => ({
    address: a.btcAddress,
    publicKey: a.btcPublicKey,
    purpose: AddressPurpose.Payment,
    addressType: a.btcAddressType === 'native' ? AddressType.p2wpkh : AddressType.p2sh,
  }),
  [AddressPurpose.Stacks]: (a) => ({
    address: a.stxAddress,
    publicKey: a.stxPublicKey,
    purpose: AddressPurpose.Stacks,
    addressType: AddressType.stacks,
  }),
};

type PurposeOptions =
  | {
      type: 'select';
      purposes: AddressPurpose[];
    }
  | {
      type: 'all';
    };

export function accountPurposeAddresses(
  account: AccountWithDetails,
  purposeOptions: PurposeOptions,
) {
  const purposes =
    purposeOptions.type === 'all' ? Object.values(AddressPurpose) : purposeOptions.purposes;
  return purposes
    .filter((purpose) => account.accountType !== 'onekey' || purpose !== AddressPurpose.Stacks)
    .map((purpose) => purposeToAddress[purpose](account));
}
