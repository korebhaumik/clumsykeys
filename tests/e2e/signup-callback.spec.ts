import { expect, test, type Page } from '@playwright/test';

const password = 'password123';
const authErrorHeaders = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'x-supabase-api-version',
  'x-supabase-api-version': '2024-01-01',
};

async function register(page: Page, email: string) {
  await page.goto('/#/account');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill('Signup callback');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
}

test('confirmation can sign in with a password when the browser has no verifier', async ({ page, browser, baseURL }) => {
  const email = 'confirm-other-browser@test.local';
  const callback = '/?auth_action=confirm&code=confirmation-code';
  await register(page, email);

  const other = await browser.newContext({ baseURL, viewport: { width: 320, height: 760 } });
  try {
    const fresh = await other.newPage();
    const errors: string[] = [];
    const exchangeRequests: string[] = [];
    fresh.on('pageerror', error => errors.push(error.message));
    fresh.on('request', request => {
      if (request.url().includes('/auth/v1/token?grant_type=pkce')) exchangeRequests.push(request.method());
    });
    await fresh.goto(callback);
    await expect(fresh).toHaveURL(`${baseURL}/#/account`);
    await expect(fresh.getByRole('alert')).toContainText('Automatic sign-in needs the browser and site where you started.');
    expect(exchangeRequests).toEqual([]);
    await expect(fresh.getByRole('button', { name: 'Request a new confirmation email' })).toBeVisible();
    expect(await fresh.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await fresh.getByLabel('Email', { exact: true }).fill(email);
    await fresh.getByLabel('Password', { exact: true }).fill(password);
    await fresh.getByRole('button', { name: 'Sign in to account' }).click();
    await expect(fresh.getByRole('heading', { name: 'Your account.' })).toBeVisible();
    await expect(fresh.getByRole('alert')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await other.close();
  }
});

test('an expired email link can be replaced using the keyboard', async ({ page, baseURL }) => {
  const email = 'confirm-resend@test.local';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 320, height: 760 });
  await page.addInitScript(() => localStorage.setItem('theme', 'classic'));
  await register(page, email);
  await page.goto('/?auth_action=confirm&utm_source=email#error=access_denied&error_code=otp_expired&error_description=provider-details&sb=');
  await expect(page).toHaveURL(`${baseURL}/?utm_source=email#/account`);
  await expect(page.getByRole('alert')).toContainText('This link expired or was already used.');
  await expect(page.getByText('provider-details')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const signIn = page.getByRole('button', { name: 'Sign in to account' });
  const resend = page.getByRole('button', { name: 'Request a new confirmation email' });
  await signIn.press('Tab');
  await expect(resend).toBeFocused();
  await resend.press('Enter');
  const emailInput = page.getByLabel('Email', { exact: true });
  await expect(emailInput).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await emailInput.fill(email);
  await emailInput.press('Tab');
  const send = page.getByRole('button', { name: 'Send confirmation email' });
  await expect(send).toBeFocused();
  await send.press('Shift+Tab');
  await expect(emailInput).toBeFocused();
  const requestPromise = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/v1/resend');
  await emailInput.press('Enter');
  const request = await requestPromise;
  expect(request.postDataJSON()).toMatchObject({ email, type: 'signup', code_challenge_method: 's256' });
  expect(request.postDataJSON().code_challenge).toBeTruthy();
  expect(new URL(request.url()).searchParams.get('redirect_to')).toBe(`${baseURL}/?auth_action=confirm`);
  await expect(page.getByRole('status')).toContainText('If your account still needs verification');
  await page.goto('/?auth_action=confirm&code=confirmation-code');
  await expect(page).toHaveURL(`${baseURL}/#/account`);
  await expect(page.getByRole('heading', { name: 'Your account.' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a used signup code and unconfirmed sign-in can both lead to confirmation recovery', async ({ page, baseURL }) => {
  const email = 'confirm-used-code@test.local';
  await register(page, email);
  await page.route('**/auth/v1/token?grant_type=pkce', route => route.fulfill({
    status: 404, headers: authErrorHeaders, json: { code: 'flow_state_not_found', message: 'Flow state not found' },
  }));
  await page.goto('/?auth_action=confirm&code=used-code');
  await expect(page).toHaveURL(`${baseURL}/#/account`);
  await expect(page.getByRole('alert')).toContainText('This link expired or was already used.');

  await page.route('**/auth/v1/token?grant_type=password', route => route.fulfill({
    status: 400, headers: authErrorHeaders, json: { code: 'email_not_confirmed', message: 'Email not confirmed' },
  }));
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in to account' }).click();
  await expect(page.getByRole('alert')).toContainText('Confirm your email before signing in.');
  await page.getByRole('button', { name: 'Request a new confirmation email' }).click();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
});
