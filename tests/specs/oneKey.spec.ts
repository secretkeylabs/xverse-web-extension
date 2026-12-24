import { expect, test } from '../fixtures/base';
import Onboarding from '../pages/onboarding';

test('OneKey import requires device authorization and allows retry after cancellation', async ({
  page,
  extensionId,
}) => {
  const onboarding = new Onboarding(page);
  await onboarding.createWalletSkipBackup(Onboarding.generateSecurePasswordCrypto());
  await page.goto(`chrome-extension://${extensionId}/options.html#/connect-hardware-wallet`);
  const entry = page.getByRole('button', { name: /Connect OneKey/ });
  await expect(entry).toBeVisible();
  await test.info().attach('OneKey selection', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
  await entry.click();
  await expect(page.getByRole('heading', { name: 'Connect OneKey' })).toBeVisible();

  const account = page.getByRole('spinbutton', { name: 'Account number' });
  const connect = page.getByRole('button', { name: 'Connect OneKey' });
  await test.info().attach('OneKey import', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
  await account.fill('0');
  await expect(connect).toBeDisabled();
  await account.fill('2');
  await page.getByRole('checkbox', { name: 'Use a passphrase wallet' }).check();
  await expect(page.getByText(/Unlock with the main PIN/)).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'usb', {
      value: {
        addEventListener() {},
        removeEventListener() {},
        getDevices: async () => [],
        requestDevice: async () => {
          document.body.dataset.usbRequested = String(
            Number(document.body.dataset.usbRequested ?? 0) + 1,
          );
          throw new DOMException('No device selected', 'NotFoundError');
        },
      },
    });
  });
  // Simulate another extension window holding an active device request.
  await page.evaluate(
    () =>
      new Promise<void>((ready) => {
        navigator.locks.request(
          'onekey-webusb',
          () =>
            new Promise<void>((release) => {
              window.addEventListener('release-onekey', () => release(), { once: true });
              ready();
            }),
        );
      }),
  );
  await connect.click();
  await expect(page.getByRole('alert')).toHaveText('Another OneKey request is in progress.');
  await expect(page.locator('body')).not.toHaveAttribute('data-usb-requested', '1');
  await page.evaluate(() => window.dispatchEvent(new Event('release-onekey')));
  // A slow SDK load or a later PSBT can outlive the original click.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', {
      value: { isActive: false },
      configurable: true,
    });
  });
  await connect.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('OneKey request cancelled. You can try again.');
  await expect(page.locator('body')).not.toHaveAttribute('data-usb-requested', '1');
  await connect.click();
  await page.getByRole('button', { name: 'Select OneKey' }).click();
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'userActivation'));
  await expect(page.locator('body')).toHaveAttribute('data-usb-requested', '1');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Use a passphrase wallet' })).toBeChecked();
  await expect(connect).toBeEnabled();
  await expect(account).toHaveValue('2');
  await connect.click();
  await expect(page.locator('body')).toHaveAttribute('data-usb-requested', '2');
  await expect(connect).toBeEnabled();
});
