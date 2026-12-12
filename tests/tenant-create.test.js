const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const createTenant = require('../lib/tenants/create');
const developerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let requests;

beforeEach(() => {
  requests = [];
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) {
      return { ok: true, json: async () => ({ id: developerId }) };
    }
    if (String(url).includes('/rest/v1/user_profiles?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: developerId,
          role: 'developer',
          display_name: 'Developer',
          tenant_id: null,
          entity_id: null,
          disabled_at: null
        }])
      };
    }
    if (String(url).includes('/rest/v1/system_settings?')) {
      return { ok: true, status: 200, text: async () => '[]' };
    }
    if (String(url).endsWith('/rest/v1/tenants') && options.method === 'POST') {
      return { ok: true, status: 201, text: async () => '' };
    }
    if (String(url).endsWith('/auth/v1/admin/users')) {
      return { ok: true, json: async () => ({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }) };
    }
    if (String(url).endsWith('/rest/v1/user_profiles') && options.method === 'POST') {
      return { ok: true, status: 201, text: async () => '' };
    }
    if (String(url).endsWith('/rest/v1/booking_entities') && options.method === 'POST') {
      return { ok: true, status: 201, text: async () => '' };
    }
    throw new Error(`Unexpected mocked request: ${url}`);
  };
});

const makeResponse = () => ({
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

const validPayload = (overrides = {}) => ({
  id: 'independent-1',
  publicCode: 'independent-1',
  name: 'Barbería independiente',
  entityType: 'independent',
  email: 'independent@example.com',
  password: 'strong-password',
  username: 'independent',
  displayName: 'Barbero Independiente',
  subscriptionDays: 30,
  membership: {
    maxBarbers: 1,
    priceCop: 50000,
    showPlanInfo: true,
    uiMode: 'full',
    modules: {
      quickTurn: true,
      adminAsBarber: false,
      dailyClosing: true,
      localCash: false,
      outOfHoursActivity: true,
      barberQuickTurns: false
    },
    saasPlanId: 'plan-superior',
    saasPlanName: 'Perfil Independiente Superior',
    independentSuppliesEnabled: true
  },
  ...overrides
});

test('creates an independent account with its selected membership and components in the initial tenant write', async () => {
  const response = makeResponse();
  await createTenant(makeRequest(validPayload()), response);

  assert.equal(response.statusCode, 201);
  const tenantRequest = requests.find(request => (
    request.url.endsWith('/rest/v1/tenants') && request.options.method === 'POST'
  ));
  const tenant = JSON.parse(tenantRequest.options.body);
  assert.equal(tenant.license_status, 'active');
  assert.equal(tenant.developer_blocked, false);
  assert.equal(tenant.auto_expiration_exempt, false);
  assert.equal(tenant.subscription_expires_at, tenant.expires_at);
  assert.equal(tenant.quick_turn_enabled, true);
  assert.deepEqual(tenant.app_settings.saasMembership, {
    maxBarbers: 1,
    priceCop: 50000,
    showPlanInfo: true,
    uiMode: 'full',
    modules: {
      quickTurn: true,
      adminAsBarber: false,
      dailyClosing: true,
      localCash: false,
      outOfHoursActivity: true,
      barberQuickTurns: false
    },
    saasPlanId: 'plan-superior',
    saasPlanName: 'Perfil Independiente Superior',
    independentSuppliesEnabled: true
  });
  assert.deepEqual(tenant.app_settings.independentServices['independent-1'], [
    { id: 'si1', nombre: 'Corte Ejecutivo Solo', precio: 30000, duracion: '30 min' }
  ]);
  const entityRequest = requests.find(request => (
    request.url.endsWith('/rest/v1/booking_entities') && request.options.method === 'POST'
  ));
  const entity = JSON.parse(entityRequest.options.body);
  assert.equal(entity.active, true);
  assert.equal(entity.access_blocked, false);
  assert.equal(entity.auto_expiration_exempt, false);
  assert.equal(entity.subscription_expires_at, tenant.expires_at);
});

test('creates a personal account when optional identity and SaaS pricing fields are empty', async () => {
  const response = makeResponse();
  await createTenant(makeRequest(validPayload({
    name: '',
    displayName: '',
    username: '',
    membership: {
      maxBarbers: '',
      priceCop: '',
      showPlanInfo: false,
      uiMode: 'custom',
      saasPlanId: 'special-personal',
      saasPlanName: 'Perfil Personal',
      modules: { quickTurn: 'active', dailyClosing: 'hidden' }
    }
  })), response);

  assert.equal(response.statusCode, 201);
  const tenantRequest = requests.find(request => (
    request.url.endsWith('/rest/v1/tenants') && request.options.method === 'POST'
  ));
  const tenant = JSON.parse(tenantRequest.options.body);
  assert.equal(tenant.name, 'Perfil de independent');
  assert.equal(tenant.quick_turn_enabled, true);
  assert.deepEqual(tenant.app_settings.saasMembership, {
    maxBarbers: 1,
    priceCop: 0,
    showPlanInfo: false,
    uiMode: 'full',
    modules: { quickTurn: 'active', dailyClosing: 'hidden' },
    saasPlanId: 'special-personal',
    saasPlanName: 'Perfil Personal',
    independentSuppliesEnabled: false
  });
  const authRequest = requests.find(request => request.url.endsWith('/auth/v1/admin/users'));
  assert.equal(JSON.parse(authRequest.options.body).user_metadata.display_name, 'independent');
  assert.equal(JSON.parse(authRequest.options.body).user_metadata.username, null);
});

test('rejects independent-only components for an ADM membership before creating the tenant', async () => {
  const response = makeResponse();
  await createTenant(makeRequest(validPayload({
    id: 'shop-1',
    publicCode: 'shop-1',
    entityType: 'shop',
    membership: {
      maxBarbers: 4,
      priceCop: 80000,
      showPlanInfo: true,
      uiMode: 'basic',
      saasPlanId: 'adm-basic',
      saasPlanName: 'ADM Básico',
      independentSuppliesEnabled: true
    }
  })), response);

  assert.equal(response.statusCode, 400);
  assert.equal(requests.some(request => (
    request.url.endsWith('/rest/v1/tenants') && request.options.method === 'POST'
  )), false);
});

test('rejects invalid SaaS module states before creating the tenant', async () => {
  const response = makeResponse();
  await createTenant(makeRequest(validPayload({
    membership: {
      ...validPayload().membership,
      modules: { quickTurn: 'true' }
    }
  })), response);

  assert.equal(response.statusCode, 400);
  assert.equal(requests.some(request => (
    request.url.endsWith('/rest/v1/tenants') && request.options.method === 'POST'
  )), false);
});
