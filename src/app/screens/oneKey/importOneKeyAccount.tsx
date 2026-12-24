import oneKeyIcon from '@assets/img/hw/onekey.svg';
import TopRow from '@components/topRow';
import useWalletReducer from '@hooks/useWalletReducer';
import useWalletSelector from '@hooks/useWalletSelector';
import Button from '@ui-library/button';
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
  gap: theme.space.m,
  padding: theme.space.l,
  h1: theme.typography.headline_xs,
  p: { color: theme.colors.white_200 },
  'label[for=onekey-account]': { width: '100%' },
  'input[type=number]': {
    border: `1px solid ${theme.colors.white_850}`,
    marginTop: theme.space.xs,
    '&:focus-visible': { outline: `2px solid ${theme.colors.action.classic}` },
    ...theme.typography.body_m,
    background: theme.colors.white_950,
    color: theme.colors.white_0,
    borderRadius: theme.radius(1),
    padding: theme.space.s,
    width: '100%',
  },
  '[role=alert]': { color: theme.colors.danger_medium },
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
      {!busy && <TopRow onClick={() => navigate('/connect-hardware-wallet')} />}
      <Content>
        <img width={48} height={48} src={oneKeyIcon} alt="" />
        <h1>{t('CONNECT_HARDWARE_WALLET.CONNECT_ONEKEY')}</h1>
        <p>{t('ONEKEY.INSTRUCTIONS')}</p>
        <label htmlFor="onekey-account">
          {t('ONEKEY.ACCOUNT')}
          <input
            id="onekey-account"
            type="number"
            min={1}
            step={1}
            value={number}
            disabled={busy}
            onChange={(e) => setNumber(e.target.value)}
          />
        </label>
        <label htmlFor="onekey-hidden">
          <input
            id="onekey-hidden"
            type="checkbox"
            checked={hidden}
            disabled={busy}
            onChange={(e) => setHidden(e.target.checked)}
          />{' '}
          {t('ONEKEY.HIDDEN')}
        </label>
        {hidden && <p>{t('ONEKEY.HIDDEN_HELP')}</p>}
        {error && <p role="alert">{error}</p>}
        <Button
          title={t('CONNECT_HARDWARE_WALLET.CONNECT_ONEKEY')}
          loading={busy}
          disabled={busy || index < 0 || index >= 0x80000000 || !Number.isInteger(index)}
          onClick={connect}
        />
      </Content>
    </>
  );
}
