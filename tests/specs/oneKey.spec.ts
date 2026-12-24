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
  await connect.click();
  await expect(page.locator('body')).toHaveAttribute('data-usb-requested', '1');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Use a passphrase wallet' })).toBeChecked();
  await expect(connect).toBeEnabled();
  await expect(account).toHaveValue('2');
  await connect.click();
  await expect(page.locator('body')).toHaveAttribute('data-usb-requested', '2');
  await expect(connect).toBeEnabled();
});
