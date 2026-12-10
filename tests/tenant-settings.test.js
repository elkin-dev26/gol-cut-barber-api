const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const handler = require('../api/tenants/[...path]');
const profileId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let requests;
let callerRole;
let adminBarberRecord;

beforeEach(() => {
  requests = [];
  callerRole = 'admin';
  adminBarberRecord = null;
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) {
      return { ok: true, json: async () => ({ id: profileId }) };
    }
    if (String(url).includes('/rest/v1/user_profiles?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: profileId,
          role: callerRole,
          display_name: 'Administrador',
          tenant_id: 'shop-1',
          entity_id: 'shop-1',
          disabled_at: null
        }])
      };
    }
    if (String(url).includes('/rest/v1/tenants?select=id,license_status,developer_blocked,expires_at,is_indefinite')) {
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
    if (String(url).includes('/rest/v1/tenants?select=license_status,developer_blocked&id=')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ license_status: 'active', developer_blocked: false }])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?select=id,tenant_id,entity_type,active,access_blocked,billing_cycle_days')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'shop-1',
          tenant_id: 'shop-1',
          entity_type: callerRole === 'independent' ? 'independent' : 'barber',
          active: true,
          access_blocked: false,
          billing_cycle_days: 30,
          billing_cycle_started_at: new Date().toISOString(),
          is_indefinite: true
        }])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?select=id,tenant_id,entity_type,name,user_id,active,access_blocked,billing_cycle_days,billing_cycle_started_at')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(adminBarberRecord ? [adminBarberRecord] : [])
      };
    }
    if (String(url).endsWith('/rest/v1/booking_entities') && options.method === 'POST') {
      adminBarberRecord = JSON.parse(options.body);
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify([adminBarberRecord])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?id=eq.') && options.method === 'PATCH') {
      adminBarberRecord = { ...adminBarberRecord, ...JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([adminBarberRecord])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?select=id,tenant_id,entity_type,active,access_blocked')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'shop-1',
          tenant_id: 'shop-1',
          entity_type: 'independent',
          active: true,
          access_blocked: false,
          is_indefinite: true
        }])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?select=active')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          active: true,
          access_blocked: false,
          billing_cycle_days: 30,
          billing_cycle_started_at: new Date().toISOString()
        }])
      };
    }
    if (String(url).includes('/rest/v1/tenants?select=id,app_settings')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'shop-1',
          app_settings: {
            services: [{ id: 's1' }],
            independentServices: { 'shop-1': [{ id: 'independent-service' }], 'other-entity': [{ id: 'private-service' }] },
            independentLogos: { 'shop-1': 'data:image/png;base64,logo', 'other-entity': 'private-logo' },
            independentSupplies: { 'shop-1': [{ id: 'supply-1' }], 'other-entity': [{ id: 'private-supply' }] },
            profilePhotos: { [profileId]: 'data:image/png;base64,photo', 'other-profile': 'private-photo' },
            saasMembership: { saasPlanName: 'Perfil Independiente Superior', independentSuppliesEnabled: true },
            developerAccountVisible: false,
            developerAccountVisibilityManuallySet: true
          }
        }])
      };
    }
    if (String(url).includes('/rest/v1/rpc/update_tenant_app_settings')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ services: [{ id: 's2' }] })
      };
    }
    throw new Error(`Unexpected mocked request: ${url}`);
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

const makeRequest = (method, body = {}, query = {}) => ({
  method,
  headers: { authorization: 'Bearer test-token' },
  body,
  query: { path: ['settings'], ...query }
});

test('admin can reload saved business settings', async () => {
  const response = makeResponse();
  await handler(makeRequest('GET', {}, { id: 'shop-1' }), response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.settings.services, [{ id: 's1' }]);
  assert.equal(response.headers['Cache-Control'], 'no-store');
});

test('dispatches tenant settings from the request URL when the catch-all parameter is absent', async () => {
  const request = makeRequest('GET', {}, { id: 'shop-1' });
  delete request.query.path;
  request.url = '/api/tenants/settings?id=shop-1';

  const response = makeResponse();
  await handler(request, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.settings.services, [{ id: 's1' }]);
});

test('independent profiles can read their own services, logo, photo and membership components', async () => {
  callerRole = 'independent';
  const response = makeResponse();
  await handler(makeRequest('GET', {}, { id: 'shop-1' }), response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.settings, {
    independentServices: { 'shop-1': [{ id: 'independent-service' }] },
    independentLogos: { 'shop-1': 'data:image/png;base64,logo' },
    independentSupplies: { 'shop-1': [{ id: 'supply-1' }] },
    profilePhotos: { [profileId]: 'data:image/png;base64,photo' },
    saasMembership: { saasPlanName: 'Perfil Independiente Superior', independentSuppliesEnabled: true },
    developerAccountVisible: false,
    developerAccountVisibilityManuallySet: true
  });
});

test('barbers can reload only their own profile photo', async () => {
  callerRole = 'barber';
  const response = makeResponse();
  await handler(makeRequest('GET', {}, { id: 'shop-1' }), response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.settings, {
    profilePhotos: { [profileId]: 'data:image/png;base64,photo' }
  });
});

test('business settings updates use the atomic merge function', async () => {
  const settings = { services: [{ id: 's2' }] };
  const response = makeResponse();
  await handler(makeRequest('PATCH', { id: 'shop-1', settings }), response);

  assert.equal(response.statusCode, 200);
  const update = requests.find(request => request.url.includes('rpc/update_tenant_app_settings'));
  assert.deepEqual(JSON.parse(update.options.body), { target_tenant_id: 'shop-1', settings_patch: settings });
});

test('admin can save a business logo through settings', async () => {
  const settings = { logo: 'data:image/png;base64,logo' };
  const response = makeResponse();
  await handler(makeRequest('PATCH', { id: 'shop-1', settings }), response);

  assert.equal(response.statusCode, 200);
  const update = requests.find(request => request.url.includes('rpc/update_tenant_app_settings'));
  assert.deepEqual(JSON.parse(update.options.body).settings_patch, settings);
});

test('independent profiles can save only their own logo map', async () => {
  callerRole = 'independent';
  const settings = {
    independentServices: { 'shop-1': [{ id: 's1' }] },
    independentLogos: { 'shop-1': 'data:image/png;base64,logo' },
    independentSupplies: { 'shop-1': [{ id: 'supply-2' }] },
    profilePhotos: { [profileId]: 'data:image/png;base64,photo' },
    developerAccountVisible: false
  };
  const response = makeResponse();
  await handler(makeRequest('PATCH', { id: 'shop-1', settings }), response);

  assert.equal(response.statusCode, 200);
  const update = requests.find(request => request.url.includes('rpc/update_tenant_app_settings'));
  assert.deepEqual(JSON.parse(update.options.body).settings_patch, settings);
});

test('independent profiles can persist the explicit manual developer-account visibility preference', async () => {
  callerRole = 'independent';
  const settings = {
    developerAccountVisible: false,
    developerAccountVisibilityManuallySet: true
  };
  const response = makeResponse();
  await handler(makeRequest('PATCH', { id: 'shop-1', settings }), response);

  assert.equal(response.statusCode, 200);
  const update = requests.find(request => request.url.includes('rpc/update_tenant_app_settings'));
  assert.deepEqual(JSON.parse(update.options.body).settings_patch, settings);
});

test('independent profiles cannot save an invalid manual visibility preference', async () => {
  callerRole = 'independent';
  const response = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { developerAccountVisibilityManuallySet: 'true' }
  }), response);

  assert.equal(response.statusCode, 403);
  assert.equal(requests.some(request => request.url.includes('rpc/update_tenant_app_settings')), false);
});

test('independent profiles cannot save a logo for another entity', async () => {
  callerRole = 'independent';
  const response = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { independentLogos: { 'another-entity': 'data:image/png;base64,logo' } }
  }), response);

  assert.equal(response.statusCode, 403);
  assert.equal(requests.some(request => request.url.includes('rpc/update_tenant_app_settings')), false);
});

test('barbers can save their own photo but not another profile or business settings', async () => {
  callerRole = 'barber';
  const ownPhotoResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { profilePhotos: { [profileId]: 'data:image/png;base64,photo' } }
  }), ownPhotoResponse);
  assert.equal(ownPhotoResponse.statusCode, 200);

  const otherPhotoResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { profilePhotos: { 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb': 'data:image/png;base64,photo' } }
  }), otherPhotoResponse);
  assert.equal(otherPhotoResponse.statusCode, 403);

  const settingsResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { services: [] }
  }), settingsResponse);
  assert.equal(settingsResponse.statusCode, 403);
});

test('admins can save only their own profile photo', async () => {
  const ownPhotoResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { profilePhotos: { [profileId]: 'data:image/png;base64,photo' } }
  }), ownPhotoResponse);
  assert.equal(ownPhotoResponse.statusCode, 200);

  const otherPhotoResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    settings: { profilePhotos: { 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb': 'data:image/png;base64,photo' } }
  }), otherPhotoResponse);
  assert.equal(otherPhotoResponse.statusCode, 403);
});

test('admin cannot read another business settings', async () => {
  const response = makeResponse();
  await handler(makeRequest('GET', {}, { id: 'shop-2' }), response);

  assert.equal(response.statusCode, 403);
  assert.equal(requests.some(request => request.url.includes('/rest/v1/tenants?select=id,app_settings')), false);
});

test('admin can enable and disable their barber booking entity', async () => {
  const enableResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    adminAsBarber: true
  }, { path: ['update'] }), enableResponse);

  assert.equal(enableResponse.statusCode, 200);
  assert.equal(enableResponse.body.adminAsBarber, true);
  assert.equal(enableResponse.body.adminBarber.user_id, profileId);
  assert.equal(enableResponse.body.adminBarber.entity_type, 'barber');
  assert.equal(adminBarberRecord.active, true);

  const disableResponse = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    adminAsBarber: false
  }, { path: ['update'] }), disableResponse);

  assert.equal(disableResponse.statusCode, 200);
  assert.equal(disableResponse.body.adminAsBarber, false);
  assert.equal(adminBarberRecord.active, false);
});

test('only the tenant admin can toggle barber booking for their own seat', async () => {
  const response = makeResponse();
  await handler(makeRequest('PATCH', {
    id: 'shop-1',
    adminAsBarber: 'true'
  }, { path: ['update'] }), response);

  assert.equal(response.statusCode, 403);
  assert.equal(adminBarberRecord, null);
});
