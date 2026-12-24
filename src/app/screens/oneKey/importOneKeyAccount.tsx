import oneKeyIcon from '@assets/img/hw/onekey.svg';
import TopRow from '@components/topRow';
import useWalletReducer from '@hooks/useWalletReducer';
import useWalletSelector from '@hooks/useWalletSelector';
import Button from '@ui-library/button';
import Callout from '@ui-library/callout';
import Checkbox from '@ui-library/checkbox';
import { InputFeedback } from '@ui-library/inputFeedback';
import Sheet from '@ui-library/sheet';
import { importOneKeyAccount, useOneKeyPrompt } from '@utils/oneKey';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';

const Content = styled.div(({ theme }) => ({
  ...theme.typography.body_m,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  overflowY: 'auto',
  gap: theme.space.m,
  padding: theme.space.l,
  h1: {
    ...theme.typography.headline_xs,
    display: 'flex',
    alignItems: 'center',
    gap: theme.space.s,
  },
  '> p': { color: theme.colors.white_200 },
  fieldset: {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.space.m,
    width: '100%',
    minWidth: 0,
    border: 0,
    padding: 0,
    margin: 0,
  },
  'label[for=onekey-account]': {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.space.xs,
    ...theme.typography.body_medium_m,
  },
  'input[type=number]': {
    width: '100%',
    border: `1px solid ${theme.colors.white_850}`,
    '&:focus-visible': { outline: `2px solid ${theme.colors.action.classic}` },
    '&[aria-invalid=true]': { borderColor: theme.colors.danger_medium },
    ...theme.typography.body_m,
    background: theme.colors.white_950,
    color: theme.colors.white_0,
    borderRadius: theme.radius(1),
    padding: theme.space.m,
  },
  '[role=alert]': { width: '100%' },
  '#onekey-account-help': { marginTop: theme.space.xxs },
}));

export function OneKeyPrompt() {
  const { t } = useTranslation();
  const prompt = useOneKeyPrompt();
  if (!prompt) return null;
  const usb = prompt.kind === 'usb';
  return (
    <Sheet
      visible
      title={t(usb ? 'ONEKEY.CHOOSE_DEVICE' : 'ONEKEY.CHOOSE_WALLET')}
      onClose={prompt.cancel}
    >
      <Content>
        <p>{t(usb ? 'ONEKEY.SELECT_DEVICE' : 'ONEKEY.WALLET_METHOD')}</p>
        {usb ? (
          <Button title={t('ONEKEY.CHOOSE_DEVICE')} onClick={() => prompt.select('usb')} />
        ) : (
          <>
            <Button title={t('ONEKEY.PASSPHRASE')} onClick={() => prompt.select('passphrase')} />
            <Button
              variant="secondary"
              title={t('ONEKEY.ATTACH_PIN')}
              onClick={() => prompt.select('attachPin')}
            />
          </>
        )}
        <Button variant="tertiary" title={t('COMMON.CANCEL')} onClick={prompt.cancel} />
      </Content>
    </Sheet>
  );
}

export default function ImportOneKey() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { network, oneKeyAccountsList } = useWalletSelector();
  const { saveOneKeyAccount, switchAccount } = useWalletReducer();
  const [number, setNumber] = useState('1');
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const index = Number(number) - 1;
  const invalid = index < 0 || index >= 0x80000000 || !Number.isInteger(index);
  const cancelled = error === t('ONEKEY.CANCELLED');
  const connect = async () => {
    setError('');
    setBusy(true);
    try {
      const id = oneKeyAccountsList.reduce((next, item) => Math.max(next, item.id + 1), 0);
      const account = await importOneKeyAccount(network.type, index, hidden, id);
      if (
        oneKeyAccountsList.some(
          (item) =>
            item.network === network.type &&
            item.btcAddresses.taproot.address === account.btcAddresses.taproot.address,
        )
      ) {
        setError(t('ONEKEY.DUPLICATE'));
        return;
      }
      saveOneKeyAccount(account);
      await switchAccount(account);
      navigate('/', { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('ONEKEY.DISCONNECTED'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <TopRow showBackButton={!busy} onClick={() => navigate('/connect-hardware-wallet')} />
      <Content>
        <h1>
          <img width={40} height={40} src={oneKeyIcon} alt="" />
          {t('CONNECT_HARDWARE_WALLET.CONNECT_ONEKEY')}
        </h1>
        <p>{t('ONEKEY.INSTRUCTIONS')}</p>
        <fieldset disabled={busy} onChange={() => setError('')}>
          <div>
            <label htmlFor="onekey-account">
              {t('ONEKEY.ACCOUNT')}
              <input
                id="onekey-account"
                type="number"
                min={1}
                step={1}
                value={number}
                aria-invalid={invalid}
                aria-describedby="onekey-account-help"
                onChange={(e) => setNumber(e.target.value)}
              />
            </label>
            <div id="onekey-account-help">
              <InputFeedback
                variant={invalid ? 'danger' : 'explicative'}
                message={t(invalid ? 'ONEKEY.INVALID_ACCOUNT' : 'ONEKEY.ACCOUNT_HELP')}
              />
            </div>
          </div>
          <Checkbox
            checkboxId="onekey-hidden"
            text={t('ONEKEY.HIDDEN')}
            checked={hidden}
            onChange={(e) => setHidden(e.target.checked)}
          />
          {hidden && <Callout bodyText={t('ONEKEY.HIDDEN_HELP')} />}
        </fieldset>
        {error && (
          <div role="alert">
            <Callout
              variant={cancelled ? 'info' : 'danger'}
              bodyText={cancelled ? t('ONEKEY.IMPORT_CANCELLED') : error}
            />
          </div>
        )}
        <Button
          title={t(error ? 'ONEKEY.RETRY' : 'CONNECT_HARDWARE_WALLET.CONNECT_ONEKEY')}
          loading={busy}
          disabled={busy || invalid}
          onClick={connect}
        />
      </Content>
    </>
  );
}
