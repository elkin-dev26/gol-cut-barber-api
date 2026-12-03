const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const handler = require('../api/appointments/[...path]');
let requests;
let rateAllowed;
let entityRecord;
let tenantRecord;
let staffAuthorized;
let staffRole;
let slotConflict;
let appointmentIdConflict;
let existingAppointment;
let insertFailureMessage;
let rateLimitError;

beforeEach(() => {
  requests = [];
  rateAllowed = true;
  staffAuthorized = false;
  staffRole = 'barber';
  slotConflict = false;
  appointmentIdConflict = false;
  existingAppointment = null;
  insertFailureMessage = '';
  rateLimitError = null;
  entityRecord = {
    id: 'barber-1',
    tenant_id: 'shop-1',
    entity_type: 'barber',
    active: true,
    is_indefinite: true
  };
  tenantRecord = {
    id: 'shop-1',
    license_status: 'active',
    developer_blocked: false,
    is_indefinite: true
  };
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).endsWith('/auth/v1/user')) {
      return {
        ok: staffAuthorized,
        json: async () => ({ id: 'staff-1' })
      };
    }
    if (String(url).includes('/rest/v1/user_profiles?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{
          id: 'staff-1',
          role: staffRole,
          tenant_id: 'shop-1',
          entity_id: 'barber-1',
          disabled_at: null
        }])
      };
    }
    if (String(url).includes('/rest/v1/booking_entities?select=active')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([entityRecord])
      };
    }
    if (String(url).includes('/rpc/consume_booking_rate_limit')) {
      if (rateLimitError) {
        return {
          ok: false,
          status: rateLimitError.status,
          text: async () => JSON.stringify({ message: rateLimitError.message })
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(rateAllowed) };
    }
    if (String(url).includes('/rest/v1/booking_entities?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([entityRecord])
      };
    }
    if (String(url).includes('/rest/v1/tenants?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([tenantRecord])
      };
    }
    if (String(url).includes('/rest/v1/appointments?select=tenant_id,booking_entity_id')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(existingAppointment ? [existingAppointment] : [])
      };
    }
    if (String(url).endsWith('/rest/v1/appointments') && options.method === 'POST') {
      if (insertFailureMessage) {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ message: insertFailureMessage })
        };
      }
      if (slotConflict || appointmentIdConflict) {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({
            code: '23505',
            message: 'duplicate key value violates unique constraint'
          })
        };
      }
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify([JSON.parse(options.body)])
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

const makeRequest = (body, authorization = '') => ({
  method: 'POST',
  headers: { 'x-forwarded-for': '203.0.113.1', authorization },
  socket: { remoteAddress: '203.0.113.1' },
  query: { path: ['create'] },
  body
});

const appointmentInput = {
  appointmentId: 'appointment-1',
  entityId: 'barber-1',
  customerName: 'Cliente',
  serviceName: 'Corte',
  appointmentDate: '2027-02-10',
  appointmentTime: '10:00 AM',
  price: 25000
};
const findAppointmentInsert = () => requests.find(request => (
  request.url.endsWith('/rest/v1/appointments') && request.options.method === 'POST'
));
const hasAppointmentInsert = () => Boolean(findAppointmentInsert());

test('stores the appointment without requiring WhatsApp or email services', async () => {
  const response = makeResponse();
  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.appointmentId, appointmentInput.appointmentId);
  assert.equal(response.body.message, 'La cita se guardó correctamente.');
  assert.equal(requests.length, 4);
  const appointment = findAppointmentInsert();
  assert.equal(JSON.parse(appointment.options.body).status, 'confirmed');
  assert.equal(appointment.url.includes('on_conflict'), false);
  assert.ok(requests.every(request => request.url.startsWith(process.env.SUPABASE_URL)));
});

test('resolves the create route from the request URL when the dynamic query path is absent', async () => {
  const request = makeRequest(appointmentInput);
  request.url = '/api/appointments/create';
  request.query = {};
  const response = makeResponse();

  await handler(request, response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.appointmentId, appointmentInput.appointmentId);
});

test('maps appointment aliases and numeric strings to the Supabase schema', async () => {
  const response = makeResponse();
  await handler(makeRequest({
    id: 'appointment-alias',
    entity_id: 'barber-1',
    sede: { id: 'shop-1' },
    customer_name: ' Cliente Alias ',
    servicio: ' Corte Alias ',
    fecha: '2027-02-10',
    hora: '11:00 AM',
    precio: '27500',
    estado: 'confirmada'
  }), response);

  assert.equal(response.statusCode, 201);
  const insertRequest = findAppointmentInsert();
  assert.deepEqual(JSON.parse(insertRequest.options.body), {
    id: 'appointment-alias',
    tenant_id: 'shop-1',
    booking_entity_id: 'barber-1',
    customer_name: 'Cliente Alias',
    service_name: 'Corte Alias',
    appointment_date: '2027-02-10',
    appointment_time: '11:00 AM',
    price: 27500,
    status: 'confirmed'
  });
});

test('accepts a barber_id and sede_id as booking identifiers', async () => {
  const response = makeResponse();
  await handler(makeRequest({
    id: 'appointment-barber-alias',
    barber_id: 'barber-1',
    sede_id: 'shop-1',
    cliente: 'Cliente',
    service_name: 'Corte',
    appointment_date: '2027-02-10',
    appointment_time: '11:30 AM',
    price: 18000
  }), response);

  assert.equal(response.statusCode, 201);
  const insertRequest = findAppointmentInsert();
  const inserted = JSON.parse(insertRequest.options.body);
  assert.equal(inserted.tenant_id, 'shop-1');
  assert.equal(inserted.booking_entity_id, 'barber-1');
  assert.equal(inserted.customer_name, 'Cliente');
  assert.equal(inserted.service_name, 'Corte');
});

test('generates a missing appointment id and defaults omitted price and status safely', async () => {
  const input = { ...appointmentInput };
  delete input.appointmentId;
  delete input.price;
  const response = makeResponse();

  await handler(makeRequest(input), response);

  assert.equal(response.statusCode, 201);
  assert.match(response.body.appointmentId, /^[0-9a-f-]{36}$/i);
  const insertRequest = findAppointmentInsert();
  const inserted = JSON.parse(insertRequest.options.body);
  assert.equal(inserted.id, response.body.appointmentId);
  assert.equal(inserted.price, 0);
  assert.equal(inserted.status, 'confirmed');
});

test('returns the Supabase insert error message to the caller', async () => {
  insertFailureMessage = 'booking_entity_id violates foreign key constraint';
  const response = makeResponse();

  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.error, insertFailureMessage);
});

test('returns a clear conflict when another client has just booked the same slot', async () => {
  slotConflict = true;
  const response = makeResponse();
  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /horario acaba de ser ocupado/i);
});

test('treats a repeated insert with the same appointment id and data as an idempotent retry', async () => {
  appointmentIdConflict = true;
  existingAppointment = {
    tenant_id: 'shop-1',
    booking_entity_id: 'barber-1',
    customer_name: 'Cliente',
    service_name: 'Corte',
    appointment_date: '2027-02-10',
    appointment_time: '10:00 AM',
    price: 25000,
    status: 'confirmed'
  };
  const response = makeResponse();

  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { appointmentId: appointmentInput.appointmentId, duplicate: true });
  assert.equal(requests.some(request => request.url.includes('on_conflict')), false);
});

test('rejects reusing an existing appointment id with different data', async () => {
  appointmentIdConflict = true;
  existingAppointment = {
    tenant_id: 'shop-1',
    booking_entity_id: 'barber-1',
    customer_name: 'Otra persona',
    service_name: 'Corte',
    appointment_date: '2027-02-10',
    appointment_time: '10:00 AM',
    price: 25000,
    status: 'confirmed'
  };
  const response = makeResponse();

  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /identificador.*ya está en uso/i);
});

test('defines an atomic partial unique index for active appointment slots', () => {
  const sql = readFileSync(join(__dirname, '..', 'supabase', 'audit_and_security.sql'), 'utf8');

  assert.match(sql, /create unique index if not exists appointments_active_slot_unique_idx/i);
  assert.match(sql, /on public\.appointments\s*\(booking_entity_id,\s*appointment_date,\s*appointment_time\)/i);
  assert.match(sql, /where status <> 'cancelled'\s+and deleted_at is null/i);
});

test('only the assigned signed-in barber can create an appointment as completed', async () => {
  const unauthorized = makeResponse();
  await handler(makeRequest({ ...appointmentInput, status: 'completed' }), unauthorized);

  assert.equal(unauthorized.statusCode, 403);
  assert.equal(hasAppointmentInsert(), false);

  requests = [];
  staffAuthorized = true;
  const response = makeResponse();
  await handler(makeRequest({ ...appointmentInput, status: 'completed' }, 'Bearer staff-token'), response);

  assert.equal(response.statusCode, 201);
  const appointment = findAppointmentInsert();
  assert.equal(JSON.parse(appointment.options.body).status, 'completed');
});

test('rejects bookings when the rate limit is exceeded', async () => {
  rateAllowed = false;
  const response = makeResponse();
  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 429);
  assert.equal(requests.length, 1);
});

test('continues booking and warns when the rate limit RPC is missing from the schema', async () => {
  rateLimitError = {
    status: 404,
    message: 'Could not find the function public.consume_booking_rate_limit(text, integer, integer) in the schema cache'
  };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  const response = makeResponse();

  try {
    await handler(makeRequest(appointmentInput), response);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(response.statusCode, 201);
  assert.equal(hasAppointmentInsert(), true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][1], /consume_booking_rate_limit/);
});

test('still rejects bookings when the rate limit RPC fails for another reason', async () => {
  rateLimitError = { status: 503, message: 'Rate limiter database unavailable.' };
  const response = makeResponse();

  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.error, rateLimitError.message);
  assert.equal(hasAppointmentInsert(), false);
});

test('rejects bookings for manually blocked barbers', async () => {
  entityRecord.access_blocked = true;
  const response = makeResponse();
  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 404);
  assert.match(response.body.error, /no está disponible/i);
  assert.equal(hasAppointmentInsert(), false);
});

test('rejects bookings in a date and shift blocked by the administrator', async () => {
  tenantRecord.booking_blackouts = [{ date: appointmentInput.appointmentDate, shift: 'Mañana' }];
  const response = makeResponse();
  await handler(makeRequest(appointmentInput), response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.error, /horario seleccionado/i);
  assert.equal(hasAppointmentInsert(), false);
});
