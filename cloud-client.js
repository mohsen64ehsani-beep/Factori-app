import { isSchemaProbeErrorReady } from './cloud-health.js';
import { createClient } from '@supabase/supabase-js';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

const SUPABASE_URL = 'https://rtlwztotaolbnjdtsjqy.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_GhG0h_Mco3UomLqxnhynnw_blPQ3ii-';
// Android custom-scheme callback. This exact URI must be allow-listed in Supabase Auth.
const FACTOORI_AUTH_REDIRECT_URL = 'com.factori.app://auth/callback';

const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: window.localStorage,
    storageKey: 'factoori-auth-v1',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    flowType: 'pkce'
  },
  global: {
    headers: { 'X-Client-Info': 'factoori-android-web/1' }
  }
});

function normalizeSignupEmail(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\\u200B-\\u200D\\u2060\\uFEFF]/g, '')
    .replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F]/g, ' ')
    .trim()
    .toLowerCase();
}

function isValidSignupEmail(value) {
  if (!value || value.length > 254 || /[\\s\\u0000-\\u001F\\u007F]/.test(value)) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (!/^[a-z0-9.!#$%&'*+\\/=?^_`{|}~-]+$/i.test(local)) return false;
  if (!domain || domain.length > 253 || !domain.includes('.')) return false;
  const labels = domain.split('.');
  return labels.every(label => label.length > 0 && label.length <= 63
    && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
    && /^[a-z]{2,63}$/i.test(labels[labels.length - 1]);
}

function unwrap(result) {
  if (result?.error) throw result.error;
  return result?.data;
}

function emitAuthCallback(detail) {
  // Let the app's inline UI script register its listener before notifying it.
  setTimeout(() => window.dispatchEvent(new CustomEvent('factoori:auth-callback', { detail })), 0);
}

const handledAuthCodes = new Set();
async function completeAuthRedirect(rawUrl) {
  if (!rawUrl) return false;
  let callback;
  try { callback = new URL(rawUrl); } catch { return false; }
  if (callback.protocol !== 'com.factori.app:' || callback.hostname !== 'auth'
    || callback.pathname.replace(/\/$/, '') !== '/callback') return false;

  const params = new URLSearchParams(callback.search);
  const fragment = new URLSearchParams(callback.hash.replace(/^#/, ''));
  const authError = params.get('error_description') || fragment.get('error_description')
    || params.get('error') || fragment.get('error');
  if (authError) throw new Error(authError);

  const code = params.get('code');
  const accessToken = fragment.get('access_token');
  const refreshToken = fragment.get('refresh_token');
  const callbackKey = code || (accessToken && refreshToken ? accessToken.slice(0, 24) : '');
  if (!callbackKey) throw new Error('لینک تأیید معتبر نیست یا اطلاعات ورود در آن وجود ندارد.');
  if (handledAuthCodes.has(callbackKey)) return true;
  handledAuthCodes.add(callbackKey);
  try {
    if (code) {
      unwrap(await client.auth.exchangeCodeForSession(code));
    } else {
      unwrap(await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }));
    }
    emitAuthCallback({ success: true });
    return true;
  } catch (error) {
    handledAuthCodes.delete(callbackKey);
    throw error;
  }
}

function reportAuthRedirectError(error) {
  console.error('[Factoori email confirmation]', error);
  emitAuthCallback({ success: false, message: error?.message || 'تأیید ایمیل انجام نشد.' });
}

async function initializeAuthDeepLinks() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await App.addListener('appUrlOpen', ({ url }) => {
      completeAuthRedirect(url).catch(reportAuthRedirectError);
    });
    const launch = await App.getLaunchUrl();
    if (launch?.url) await completeAuthRedirect(launch.url);
  } catch (error) {
    reportAuthRedirectError(error);
  }
}

const DEVICE_KEY_DB = 'factoori-device-keys-v1';
const DEVICE_KEY_STORE = 'keys';

function openDeviceKeyStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DEVICE_KEY_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(DEVICE_KEY_STORE)) {
        request.result.createObjectStore(DEVICE_KEY_STORE, { keyPath: 'deviceId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('ذخیره‌سازی امن کلید دستگاه در دسترس نیست.'));
  });
}

async function saveDevicePrivateKey(deviceId, businessId, privateKey) {
  const db = await openDeviceKeyStore();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readwrite');
      tx.objectStore(DEVICE_KEY_STORE).put({ deviceId, businessId, privateKey, savedAt: Date.now() });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('ذخیره کلید دستگاه انجام نشد.'));
    });
  } finally { db.close(); }
}

async function getDevicePrivateKey(deviceId) {
  const db = await openDeviceKeyStore();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readonly');
      const request = tx.objectStore(DEVICE_KEY_STORE).get(deviceId);
      request.onsuccess = () => resolve(request.result?.privateKey || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

async function deleteDevicePrivateKey(deviceId) {
  const db = await openDeviceKeyStore();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DEVICE_KEY_STORE, 'readwrite');
      tx.objectStore(DEVICE_KEY_STORE).delete(deviceId);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const api = {
  url: SUPABASE_URL,
  async getSession() {
    const result = await client.auth.getSession();
    return unwrap(result)?.session || null;
  },
  async getUser() {
    const result = await client.auth.getUser();
    return unwrap(result)?.user || null;
  },
  async signIn(email, password) {
    return unwrap(await client.auth.signInWithPassword({ email: String(email || '').trim(), password }));
  },
  async resendSignupConfirmation(email) {
    const normalizedEmail = normalizeSignupEmail(email);
    if (!isValidSignupEmail(normalizedEmail)) throw new Error('نشانی ایمیل معتبر نیست. لطفاً آدرس را بررسی کنید.');
    return unwrap(await client.auth.resend({
      type: 'signup',
      email: normalizedEmail,
      options: { emailRedirectTo: FACTOORI_AUTH_REDIRECT_URL }
    }));
  },
  async signUp(email, password, displayName) {
    const normalizedEmail = normalizeSignupEmail(email);
    if (!isValidSignupEmail(normalizedEmail)) {
      const error = new Error('نشانی ایمیل معتبر نیست. فاصله یا نویسه اضافی را حذف کنید و قالب ایمیل را بررسی کنید.');
      error.code = 'email_address_invalid';
      throw error;
    }
    const data = unwrap(await client.auth.signUp({
      email: normalizedEmail,
      password,
      options: {
        data: { display_name: String(displayName || '').trim() },
        emailRedirectTo: FACTOORI_AUTH_REDIRECT_URL
      }
    }));
    // Supabase intentionally masks duplicate-email errors when email confirmations are enabled.
    // Its documented anti-enumeration response is a user with an empty identities array.
    if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) {
      const error = new Error('این ایمیل قبلاً در فاکتوری ثبت‌نام شده است؛ از بخش ورود استفاده کنید.');
      error.code = 'user_already_exists';
      throw error;
    }
    return data;
  },
  async signOut() {
    return unwrap(await client.auth.signOut());
  },
  onAuthStateChange(callback) {
    return client.auth.onAuthStateChange((event, session) => {
      try { callback?.(event, session || null); } catch (error) { console.error('[Factoori cloud auth]', error); }
    }).data.subscription;
  },
  async listBusinesses(userId) {
    if (!userId) throw new Error('برای دریافت کسب‌وکارها ابتدا وارد حساب شوید.');
    const memberships = unwrap(await client.from('business_members')
      .select('business_id,role_code,status')
      .eq('user_id', userId)
      .eq('status', 'active')) || [];
    if (!memberships.length) return [];
    const ids = [...new Set(memberships.map(row => row.business_id).filter(Boolean))];
    const businesses = unwrap(await client.from('businesses')
      .select('id,name,status,owner_user_id')
      .in('id', ids)) || [];
    const roles = new Map(memberships.map(row => [row.business_id, row.role_code]));
    return businesses.map(row => ({ ...row, role_code: roles.get(row.id) || 'viewer' }));
  },
  async createBusiness(name) {
    const result = unwrap(await client.rpc('create_business', { p_name: String(name || '').trim() }));
    return typeof result === 'string' ? result : Array.isArray(result) ? result[0] : result;
  },
  async getEntitlements(businessId) {
    return unwrap(await client.rpc('get_business_entitlements', { p_business_id: businessId })) || [];
  },
  async claimLicense(businessId, licenseKey) {
    if (!businessId || !String(licenseKey || '').trim()) {
      throw new Error('کسب‌وکار و کد لایسنس برای ثبت مالکیت الزامی است.');
    }
    return unwrap(await client.rpc('claim_factori_license', {
      p_license_key: String(licenseKey).trim(),
      p_business_id: businessId
    }));
  },
  async createDocumentDraft(payload) {
    return unwrap(await client.rpc('create_document_draft', {
      p_business_id: payload.businessId,
      p_document_type: payload.documentType,
      p_contact_id: payload.contactId || null,
      p_warehouse_id: payload.warehouseId || null,
      p_fiscal_period_id: payload.fiscalPeriodId || null,
      p_document_date: payload.documentDate,
      p_due_date: payload.dueDate || null,
      p_notes: payload.notes || null,
      p_discount_amount: payload.discountAmount || 0,
      p_tax_rate: payload.taxRate ?? null,
      p_items: payload.items || [],
      p_idempotency_key: payload.idempotencyKey
    }));
  },
  async registerSyncDevice(payload) {
    if (!payload?.businessId) throw new Error('کسب‌وکار برای ثبت دستگاه مشخص نشده است.');
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
      throw new Error('این دستگاه از ذخیره‌سازی کلید و امضای رمزنگاری‌شده پشتیبانی نمی‌کند.');
    }
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const privateKey = await crypto.subtle.importKey('jwk', privateJwk,
      { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    delete privateJwk.d;
    const deviceId = unwrap(await client.rpc('register_sync_device_secure', {
      p_business_id: payload.businessId,
      p_device_name: payload.deviceName || 'Factoori device',
      p_platform: payload.platform || 'android',
      p_device_public_key: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y }
    }));
    try {
      await saveDevicePrivateKey(deviceId, payload.businessId, privateKey);
      try { localStorage.setItem('factoori:sync-device:' + payload.businessId, deviceId); }
      catch (storageError) { await deleteDevicePrivateKey(deviceId); throw storageError; }
    } catch (error) {
      await client.rpc('revoke_sync_device', { p_business_id: payload.businessId, p_device_id: deviceId });
      throw error;
    }
    return { deviceId, businessId: payload.businessId, proofRequired: true };
  },
  async ensureSyncDevice(payload) {
    if (!payload?.businessId) throw new Error('کسب‌وکار برای تأیید دستگاه مشخص نشده است.');
    let deviceId = '';
    try { deviceId = localStorage.getItem('factoori:sync-device:' + payload.businessId) || ''; } catch {}
    if (deviceId && await getDevicePrivateKey(deviceId)) {
      return await api.proveSyncDevice({ businessId: payload.businessId, deviceId });
    }
    if (deviceId) {
      await this.revokeSyncDevice(payload.businessId, deviceId);
    }
    const registered = await this.registerSyncDevice(payload);
    return await api.proveSyncDevice({ businessId: payload.businessId, deviceId: registered.deviceId });
  },
  async proveSyncDevice(payload) {
    if (!payload?.businessId || !payload?.deviceId) throw new Error('دستگاه برای تأیید مشخص نشده است.');
    const privateKey = await getDevicePrivateKey(payload.deviceId);
    if (!privateKey) throw new Error('کلید خصوصی این دستگاه پیدا نشد؛ دستگاه را دوباره ثبت کنید.');
    const challenge = unwrap(await client.rpc('create_sync_device_challenge', {
      p_business_id: payload.businessId, p_device_id: payload.deviceId
    }));
    const signedMessage = [challenge.challenge_id, challenge.nonce, challenge.business_id,
      challenge.device_id, challenge.user_id].join('.');
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(signedMessage)
    );
    const proof = unwrap(await client.functions.invoke('prove-sync-device', {
      body: { challenge_id: challenge.challenge_id, nonce: challenge.nonce, signature: toBase64Url(signature) }
    }));
    if (!proof?.verified) throw new Error('تأیید رمزنگاری‌شده دستگاه انجام نشد.');
    return proof;
  },
  getSyncDeviceId(businessId) {
    try { return localStorage.getItem('factoori:sync-device:' + businessId) || ''; } catch { return ''; }
  },
  async syncCurrencyPreference(payload) {
    if (!payload?.businessId) throw new Error('کسب‌وکار برای همگام‌سازی واحد پول مشخص نشده است.');
    const displayUnit = String(payload?.database?.cu || 'ریال') === 'تومان' ? 'toman' : 'rial';
    return unwrap(await client.rpc('web_sync_currency_display_unit', {
      p_business_id: payload.businessId,
      p_display_unit: displayUnit
    }));
  },
  async syncStageFinancialRecords(payload) {
    const allowed = new Set(['pay', 'supplierPayments', 'expenses', 'otherincome']);
    if (!payload?.businessId || !payload?.deviceId || !Array.isArray(payload?.operations)
      || payload.operations.some(operation => !allowed.has(operation?.collection)
        || operation?.operation_type !== 'upsert')) {
      throw new Error('بسته انتقال سوابق مالی نامعتبر است؛ فقط ثبت/به‌روزرسانی سوابق مجاز است.');
    }
    const results = [];
    for (let offset = 0; offset < payload.operations.length; offset += 100) {
      const batch = payload.operations.slice(offset, offset + 100);
      const response = unwrap(await client.rpc('sync_stage_financial_records', {
        p_business_id: payload.businessId,
        p_device_id: payload.deviceId,
        p_operations: batch
      }));
      if (!Array.isArray(response)) throw new Error('پاسخ انتقال سوابق مالی معتبر نیست.');
      results.push(...response);
    }
    return results;
  },
  async syncPush(payload) {
    if (!payload?.businessId || !payload?.deviceId || !Array.isArray(payload?.operations) || payload.operations.length > 100) {
      throw new Error('بسته همگام‌سازی معتبر نیست؛ حداکثر ۱۰۰ عملیات مجاز است.');
    }
    return unwrap(await client.rpc('sync_push', {
      p_business_id: payload.businessId,
      p_device_id: payload.deviceId,
      p_operations: payload.operations
    }));
  },
  async syncPull(payload) {
    if (!payload?.businessId || !payload?.deviceId) throw new Error('کسب‌وکار یا دستگاه همگام‌سازی مشخص نشده است.');
    return unwrap(await client.rpc('sync_pull', {
      p_business_id: payload.businessId,
      p_device_id: payload.deviceId,
      p_since_revision: Math.max(0, Number(payload.sinceRevision) || 0),
      p_limit: Math.min(500, Math.max(1, Number(payload.limit) || 200))
    }));
  },
  async syncPushBatches(payload) {
    if (!payload?.businessId || !payload?.deviceId || !Array.isArray(payload?.operations)) {
      throw new Error('اطلاعات ارسال همگام‌سازی کامل نیست.');
    }
    const results = [];
    for (let offset = 0; offset < payload.operations.length; offset += 100) {
      const batch = payload.operations.slice(offset, offset + 100);
      const result = await api.syncPush({
        businessId: payload.businessId,
        deviceId: payload.deviceId,
        operations: batch
      });
      if (!Array.isArray(result)) throw new Error('پاسخ سرور برای بسته همگام‌سازی معتبر نیست.');
      results.push(...result);
    }
    return results;
  },
  async syncPullAll(payload) {
    if (!payload?.businessId || !payload?.deviceId) {
      throw new Error('کسب‌وکار یا دستگاه همگام‌سازی مشخص نشده است.');
    }
    let cursor = Math.max(0, Number(payload.sinceRevision) || 0);
    const records = [];
    const pages = [];
    const maxPages = Math.min(1000, Math.max(1, Number(payload.maxPages) || 100));
    for (let page = 0; page < maxPages; page++) {
      const result = await api.syncPull({
        businessId: payload.businessId,
        deviceId: payload.deviceId,
        sinceRevision: cursor,
        limit: 500
      });
      if (!result || !Array.isArray(result.records)) {
        throw new Error('ساختار پاسخ دریافت همگام‌سازی معتبر نیست.');
      }
      pages.push(result);
      if (result.reset_required) {
        return { records: [], pages, nextCursor: 0, resetRequired: true, hasMore: true };
      }
      records.push(...result.records);
      const next = Math.max(0, Number(result.next_cursor) || 0);
      if (result.has_more && next <= cursor) {
        throw new Error('مکان‌نمای همگام‌سازی پیشرفت نکرد؛ برای جلوگیری از حلقه بی‌نهایت عملیات متوقف شد.');
      }
      cursor = next;
      if (!result.has_more) {
        return { records, pages, nextCursor: cursor, resetRequired: false, hasMore: false };
      }
    }
    return { records, pages, nextCursor: cursor, resetRequired: false, hasMore: true };
  },
  async revokeSyncDevice(businessId, deviceId) {
    const result = unwrap(await client.rpc('revoke_sync_device', {
      p_business_id: businessId, p_device_id: deviceId
    }));
    await deleteDevicePrivateKey(deviceId);
    try { if (localStorage.getItem('factoori:sync-device:' + businessId) === deviceId) localStorage.removeItem('factoori:sync-device:' + businessId); } catch {}
    return result;
  },
  async postJournalEntry(payload) {
    if (!payload?.businessId || !payload?.entryDate || !payload?.idempotencyKey || !Array.isArray(payload?.lines)) {
      throw new Error('اطلاعات سند حسابداری کامل نیست.');
    }
    return unwrap(await client.rpc('post_journal_entry', {
      p_business_id: payload.businessId,
      p_entry_date: payload.entryDate,
      p_description: payload.description || null,
      p_fiscal_period_id: payload.fiscalPeriodId || null,
      p_lines: payload.lines,
      p_idempotency_key: payload.idempotencyKey
    }));
  },
  async setFinancialAccountLedgerMap(payload) {
    if (!payload?.businessId || !payload?.financialAccountId || !payload?.chartAccountId) {
      throw new Error('اتصال حساب مالی به سرفصل حسابداری کامل نیست.');
    }
    return unwrap(await client.rpc('set_financial_account_ledger_map', {
      p_business_id: payload.businessId,
      p_financial_account_id: payload.financialAccountId,
      p_chart_account_id: payload.chartAccountId
    }));
  },
  async postAccountTransfer(payload) {
    if (!payload?.businessId || !payload?.fromAccountId || !payload?.toAccountId
      || !payload?.amount || !payload?.transferDate || !payload?.idempotencyKey) {
      throw new Error('اطلاعات انتقال بین حساب‌ها کامل نیست.');
    }
    return unwrap(await client.rpc('post_account_transfer', {
      p_business_id: payload.businessId,
      p_from_account_id: payload.fromAccountId,
      p_to_account_id: payload.toAccountId,
      p_amount: payload.amount,
      p_transfer_date: payload.transferDate,
      p_note: payload.note || null,
      p_idempotency_key: payload.idempotencyKey,
      p_fiscal_period_id: payload.fiscalPeriodId || null
    }));
  },
  async postStockTransfer(payload) {
    if (!payload?.businessId || !payload?.fromWarehouseId || !payload?.toWarehouseId
      || !payload?.transferDate || !payload?.idempotencyKey || !Array.isArray(payload?.items)) {
      throw new Error('اطلاعات انتقال انبار کامل نیست.');
    }
    return unwrap(await client.rpc('post_stock_transfer', {
      p_business_id: payload.businessId,
      p_from_warehouse_id: payload.fromWarehouseId,
      p_to_warehouse_id: payload.toWarehouseId,
      p_transfer_date: payload.transferDate,
      p_note: payload.note || null,
      p_items: payload.items,
      p_idempotency_key: payload.idempotencyKey
    }));
  },
  async manageBusinessMembers(payload) {
    if (!payload?.businessId || !['list', 'create'].includes(payload.action)) {
      throw new Error('درخواست مدیریت کارکنان معتبر نیست.');
    }
    const result = await client.functions.invoke('manage-business-members', { body: payload });
    return unwrap(result);
  },
  async getBusinessMemberPermissions(businessId, userId) {
    if (!businessId) throw new Error('کسب‌وکار مشخص نشده است.');
    return unwrap(await client.rpc('get_business_member_permissions', {
      p_business_id: businessId, p_member_user_id: userId || null
    })) || [];
  },
  async setBusinessMemberRole(businessId, userId, roleCode) {
    return unwrap(await client.rpc('update_business_member_role', {
      p_business_id: businessId, p_member_user_id: userId, p_role_code: roleCode
    }));
  },
  async setBusinessMemberStatus(businessId, userId, status) {
    return unwrap(await client.rpc('set_business_member_status', {
      p_business_id: businessId, p_member_user_id: userId, p_status: status
    }));
  },
  async setBusinessMemberPermission(businessId, userId, permissionCode, allowed) {
    return unwrap(await client.rpc('set_business_member_permission_override', {
      p_business_id: businessId, p_member_user_id: userId,
      p_permission_code: permissionCode, p_allowed: allowed,
      p_reason: 'Updated from Factoori app'
    }));
  },
  async clearBusinessMemberPermission(businessId, userId, permissionCode) {
    return unwrap(await client.rpc('clear_business_member_permission_override', {
      p_business_id: businessId, p_member_user_id: userId,
      p_permission_code: permissionCode
    }));
  },
  async getClientHealth() {
    // A successful Auth session alone does not mean the shared-account schema
    // has been deployed. Probe every relation required by the account UI and
    // verify that the entitlements RPC is present before enabling business actions.
    const relationChecks = await Promise.all([
      client.from('profiles').select('id').limit(0),
      client.from('businesses').select('id').limit(0),
      client.from('business_members').select('business_id').limit(0),
      client.from('permission_catalog').select('code').limit(0),
      client.from('documents').select('id').limit(0),
      client.from('business_settings').select('business_id').limit(0)
    ]);
    if (relationChecks.some(result => result.error)) return false;

    // Use a deliberately nonexistent business only to probe the RPC endpoint.
    // A business-not-found / authorization error proves the function exists;
    // PostgREST's PGRST202 means the function itself is not exposed/found.
    const probeBusinessId = '00000000-0000-0000-0000-000000000000';
    const publicKeyProbe = {
      kty: 'EC', crv: 'P-256',
      x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      y: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    };
    const [entitlementProbe, licenseClaimProbe, createBusinessProbe, draftProbe, registerDeviceProbe,
      challengeProbe, pushProbe, pullProbe, accountMapProbe, accountTransferProbe, currencyPreferenceProbe, stageFinancialProbe,
      revokeDeviceProbe, journalPostProbe, stockTransferProbe, memberPermissionsProbe,
      memberRoleProbe, memberStatusProbe, memberPermissionProbe, clearMemberPermissionProbe] = await Promise.all([
      client.rpc('claim_factori_license', { p_license_key: '', p_business_id: probeBusinessId }),
      client.rpc('get_business_entitlements', { p_business_id: probeBusinessId }),
      // Empty name is intentionally invalid; the function must reject it without creating a row.
      client.rpc('create_business', { p_name: '' }),
      // Unknown business is intentionally unauthorized; this only verifies the RPC is deployed.
      client.rpc('create_document_draft', {
        p_business_id: probeBusinessId,
        p_document_type: 'goods_sale',
        p_items: []
      }),
      client.rpc('register_sync_device_secure', {
        p_business_id: probeBusinessId, p_device_name: 'health-probe',
        p_platform: 'web', p_device_public_key: publicKeyProbe
      }),
      client.rpc('create_sync_device_challenge', {
        p_business_id: probeBusinessId, p_device_id: probeBusinessId
      }),
      client.rpc('sync_push', { p_business_id: probeBusinessId, p_device_id: probeBusinessId, p_operations: [] }),
      client.rpc('sync_pull', {
        p_business_id: probeBusinessId, p_device_id: probeBusinessId, p_since_revision: 0, p_limit: 1
      }),
      client.rpc('set_financial_account_ledger_map', {
        p_business_id: probeBusinessId, p_financial_account_id: probeBusinessId, p_chart_account_id: probeBusinessId
      }),
      client.rpc('post_account_transfer', {
        p_business_id: probeBusinessId, p_from_account_id: probeBusinessId, p_to_account_id: probeBusinessId,
        p_amount: 1, p_transfer_date: '2000-01-01', p_note: null, p_idempotency_key: 'health-probe-001'
      }),
      client.rpc('web_sync_currency_display_unit', {
        p_business_id: probeBusinessId, p_display_unit: 'toman'
      }),
      client.rpc('sync_stage_financial_records', {
        p_business_id: probeBusinessId, p_device_id: probeBusinessId, p_operations: []
      }),
      // These are called by device management and transactional accounting/inventory flows.
      // The nonexistent business must fail authorization, not report a missing RPC.
      client.rpc('revoke_sync_device', {
        p_business_id: probeBusinessId, p_device_id: probeBusinessId
      }),
      client.rpc('post_journal_entry', {
        p_business_id: probeBusinessId, p_entry_date: '2000-01-01',
        p_description: null, p_fiscal_period_id: null, p_lines: [],
        p_idempotency_key: 'health-probe-journal'
      }),
      client.rpc('post_stock_transfer', {
        p_business_id: probeBusinessId, p_from_warehouse_id: probeBusinessId,
        p_to_warehouse_id: probeBusinessId, p_transfer_date: '2000-01-01',
        p_note: null, p_items: [], p_idempotency_key: 'health-probe-stock'
      }),
      client.rpc('get_business_member_permissions', {
        p_business_id: probeBusinessId, p_member_user_id: probeBusinessId
      }),
      client.rpc('update_business_member_role', {
        p_business_id: probeBusinessId, p_member_user_id: probeBusinessId, p_role_code: 'invalid'
      }),
      client.rpc('set_business_member_status', {
        p_business_id: probeBusinessId, p_member_user_id: probeBusinessId, p_status: 'invalid'
      }),
      client.rpc('set_business_member_permission_override', {
        p_business_id: probeBusinessId, p_member_user_id: probeBusinessId,
        p_permission_code: 'invalid', p_allowed: null, p_reason: null
      }),
      client.rpc('clear_business_member_permission_override', {
        p_business_id: probeBusinessId, p_member_user_id: probeBusinessId, p_permission_code: 'invalid'
      })
    ]);
    const rpcResults = [entitlementProbe, licenseClaimProbe, createBusinessProbe, draftProbe, registerDeviceProbe,
      challengeProbe, pushProbe, pullProbe, accountMapProbe, accountTransferProbe, currencyPreferenceProbe, stageFinancialProbe,
      revokeDeviceProbe, journalPostProbe, stockTransferProbe, memberPermissionsProbe,
      memberRoleProbe, memberStatusProbe, memberPermissionProbe, clearMemberPermissionProbe];
    // A transport failure has no Postgres/PostgREST code and must never be
    // interpreted as proof that the schema is deployed.
    const rpcReady = rpcResults.every(result => isSchemaProbeErrorReady(result.error));
    if (!rpcReady) return false;

    // A 400 response for an empty body means the function is deployed and correctly rejects
    // malformed input. A 404/relay error means device proof is not ready on this project.
    const proofProbe = await client.functions.invoke('prove-sync-device', { body: {} });
    const proofStatus = proofProbe.error?.context?.status;
    if (proofProbe.error && proofStatus !== 400) return false;
    const memberManagementProbe = await client.functions.invoke('manage-business-members', { body: {} });
    const memberManagementStatus = memberManagementProbe.error?.context?.status;
    return !memberManagementProbe.error || memberManagementStatus === 400;
  }
};

window.FactooriCloud = Object.freeze(api);
initializeAuthDeepLinks();
