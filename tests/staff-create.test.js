const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const handler = require('../api/staff/create');
let requests;
let existingProfile;
let existingEntityActive;
let existingEntityBlocked;
let deletionAudit;
let callerRole;
let allowNewAuthUser;

beforeEach(() => {
  requests = [];
  existingProfile = {
    id: 'barber-auth',
    role: 'barber',
    tenant_id: 'shop-1',
    entity_id: 'barber-old',
    disabled_at: new Date(Date.now() - 1000).toISOString()
  };
  existingEntityActive = false;
  existingEntityBlocked = true;
  deletionAudit = [];
  callerRole = 'admin';
  allowNewAuthUser = false;
  global.fetch = async (url, options = {}) => {
    const urlString = String(url);
    requests.push({ url: urlString, options });
    if (urlString.endsWith('/auth/v1/user')) {
      return { ok: true, json: async () => ({ id: 'admin-1' }) };
    }
    if (urlString.includes('/auth/v1/admin/users?page=1')) {
      return {
        ok: true,
        json: async () => ({ users: [{ id: 'barber-auth', email: 'barber@example.com' }] })
      };
    }
    if (urlString.endsWith('/auth/v1/admin/users')) {
      if (allowNewAuthUser) {
        return { ok: true, json: async () => ({ id: 'new-barber-auth' }) };
      }
      return {
        ok: false,
        status: 422,
        json: async () => ({ code: 'email_exists', msg: 'User already registered' })
      };
    }
    if (urlString.includes('/rest/v1/user_profiles?select=id,role,display_name')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'admin-1',
          role: callerRole,
          tenant_id: callerRole === 'developer' ? null : 'shop-1',
          disabled_at: null
        }])
      };
    }
    if (urlString.endsWith('/rest/v1/user_profiles') && options.method === 'POST') {
      return { ok: true, status: 201, text: async () => '' };
    }
    if (urlString.endsWith('/rest/v1/booking_entities') && options.method === 'POST') {
      return { ok: true, status: 201, text: async () => '' };
    }
    if (urlString.includes('/rest/v1/tenants?select=id,license_status,developer_blocked,expires_at,is_indefinite')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'shop-1',
          license_status: 'active',
          developer_blocked: false,
          is_indefinite: true
        }])
      };
    }
    if (urlString.includes('/rest/v1/tenants?select=id,license_status,developer_blocked&id=')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'shop-1',
          license_status: 'active',
          developer_blocked: false
        }])
      };
    }
    if (urlString.includes('/rest/v1/user_profiles?select=id,role,tenant_id,entity_id,disabled_at')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([existingProfile])
      };
    }
    if (urlString.includes('/rest/v1/booking_entities?select=id,tenant_id,entity_type,user_id')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'barber-old',
          tenant_id: 'shop-1',
          entity_type: 'barber',
          user_id: 'barber-auth',
          active: existingEntityActive,
          access_blocked: existingEntityBlocked
        }])
      };
    }
    if (urlString.includes('/rest/v1/audit_logs?select=id,created_at')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(deletionAudit)
      };
    }
    if (urlString.includes('/rest/v1/booking_entities?id=eq.barber-old')
      || urlString.includes('/rest/v1/user_profiles?id=eq.barber-auth')) {
      return { ok: true, status: 204, text: async () => '' };
    }
    throw new Error(`Unexpected mocked request: ${urlString}`);
  };
});

const makeResponse = () => ({
  headers: {},
  setHeader(name, value) {
    this.headers[name] = value;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  }
});

const makeRequest = (body) => ({
  method: 'POST',
  headers: { authorization: 'Bearer test-token' },
  body
});

const barberRequest = () => ({
  role: 'barber',
  email: 'barber@example.com',
  password: 'new-password-123',
  username: 'barbero',
  displayName: 'Barbero Reactivado',
  tenantId: 'shop-1',
  entityId: 'barber-new'
});

test('reactivates a disabled barber using the existing Auth user and booking entity', async () => {
  const response = makeResponse();
  await handler(makeRequest(barberRequest()), response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.userId, 'barber-auth');
  assert.equal(response.body.entityId, 'barber-old');
  assert.equal(response.body.reactivated, true);
  assert.equal(response.body.passwordRetained, true);
  const entityPatch = requests.find(request => request.url.includes('/rest/v1/booking_entities?id=eq.barber-old'));
  const profilePatch = requests.find(request => request.url.includes('/rest/v1/user_profiles?id=eq.barber-auth'));
  const entityUpdates = JSON.parse(entityPatch.options.body);
  assert.equal(entityUpdates.name, 'Barbero Reactivado');
  assert.equal(entityUpdates.active, true);
  assert.equal(entityUpdates.access_blocked, false);
  assert.equal(entityUpdates.auto_expiration_exempt, false);
  assert.equal(entityUpdates.subscription_expires_at, entityUpdates.expires_at);
  assert.deepEqual(JSON.parse(profilePatch.options.body), {
    display_name: 'Barbero Reactivado',
    username: 'barbero',
    entity_id: 'barber-old',
    disabled_at: null
  });
  assert.equal(requests.some(request => request.url.endsWith('/auth/v1/admin/users')
    && request.options.method === 'DELETE'), false);
});

test('developer creates a barber active with the applied subscription expiry', async () => {
  callerRole = 'developer';
  allowNewAuthUser = true;
  const response = makeResponse();
  await handler(makeRequest({
    ...barberRequest(),
    role: 'barber',
    subscriptionDays: 45,
    isIndefinite: false
  }), response);

  assert.equal(response.statusCode, 201);
  const entityRequest = requests.find(request => (
    request.url.endsWith('/rest/v1/booking_entities') && request.options.method === 'POST'
  ));
  const entity = JSON.parse(entityRequest.options.body);
  assert.equal(entity.active, true);
  assert.equal(entity.access_blocked, false);
  assert.equal(entity.auto_expiration_exempt, false);
  assert.equal(entity.subscription_expires_at, entity.expires_at);
  assert.ok(new Date(entity.expires_at).getTime() > Date.now());
});

test('does not automatically bind an existing Auth user unless the old barber profile is disabled', async () => {
  existingProfile = { ...existingProfile, disabled_at: null };
  const response = makeResponse();
  await handler(makeRequest(barberRequest()), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /solo se puede reactivar automáticamente/i);
  assert.equal(requests.some(request => request.options.method === 'PATCH'), false);
});

test('does not reactivate an old barber profile from another tenant', async () => {
  existingProfile = { ...existingProfile, tenant_id: 'other-shop' };
  const response = makeResponse();
  await handler(makeRequest(barberRequest()), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /solo se puede reactivar automáticamente/i);
  assert.equal(requests.some(request => request.options.method === 'PATCH'), false);
});

test('allows legacy soft-deleted profiles only when a matching deletion audit is newer than the lock', async () => {
  existingEntityActive = true;
  existingEntityBlocked = false;
  deletionAudit = [{ id: 'audit-1', created_at: new Date(Date.now() + 60000).toISOString() }];
  const response = makeResponse();
  await handler(makeRequest(barberRequest()), response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.reactivated, true);
  assert.ok(requests.some(request => request.url.includes('/rest/v1/audit_logs?select=id,created_at')));
});

test('does not let an admin reactivate an account that was manually locked without a matching deletion', async () => {
  existingEntityActive = true;
  existingEntityBlocked = true;
  const response = makeResponse();
  await handler(makeRequest(barberRequest()), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /bloqueado.*no se encontró una baja/i);
  assert.equal(requests.some(request => request.options.method === 'PATCH'), false);
});
