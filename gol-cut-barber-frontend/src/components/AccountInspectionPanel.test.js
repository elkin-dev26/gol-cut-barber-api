import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';

jest.mock('../supabaseClient', () => ({
  supabase: {
    from: jest.fn(),
    channel: jest.fn(),
    removeChannel: jest.fn()
  },
  supabaseConfigured: true
}));

import { supabase } from '../supabaseClient';
import AccountInspectionPanel from './AccountInspectionPanel';

const mockAuditEntries = [];
const account = {
  id: 'tenant-1',
  tenantId: 'tenant-1',
  kind: 'tenant',
  name: 'Sede Central',
  role: 'Administrador',
  location: 'Bogotá'
};

beforeEach(() => {
  mockAuditEntries.splice(0, mockAuditEntries.length);
  supabase.from.mockImplementation(table => {
    const dataByTable = {
      appointments: [],
      tenants: { id: 'tenant-1', name: 'Sede Central', app_settings: {} },
      audit_logs: mockAuditEntries,
      monthly_summaries: []
    };
    const result = { data: dataByTable[table], error: null };
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => Promise.resolve(result),
      maybeSingle: () => Promise.resolve(result),
      then: (resolve, reject) => Promise.resolve(result).then(resolve, reject)
    };
    return query;
  });
  supabase.channel.mockImplementation(() => {
    const channel = {
      on: () => channel,
      subscribe: callback => {
        callback('SUBSCRIBED');
        return channel;
      }
    };
    return channel;
  });
});

test('shows readable audit events newest first and a recent activity count', async () => {
  const now = Date.now();
  mockAuditEntries.push(
    {
      id: 'old-event',
      tenant_id: 'tenant-1',
      actor_name: 'Admin',
      actor_role: 'admin',
      action_type: 'services.updated',
      details_before_after: { target_type: 'tenant', target_id: 'tenant-1' },
      created_at: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString()
    },
    {
      id: 'profile-event',
      tenant_id: 'tenant-1',
      actor_name: 'Admin',
      actor_role: 'admin',
      action_type: 'barber.created',
      details_before_after: {
        target_type: 'barber',
        target_id: 'barber-1',
        after: { name: 'Barbero Nuevo' }
      },
      created_at: new Date(now - 2 * 60 * 60 * 1000).toISOString()
    },
    {
      id: 'password-event',
      tenant_id: 'tenant-1',
      actor_name: 'Admin',
      actor_role: 'admin',
      action_type: 'password.changed',
      details_before_after: {
        target_type: 'account',
        target_id: 'tenant-1',
        after: { password_changed_at: new Date(now).toISOString() }
      },
      created_at: new Date(now).toISOString()
    }
  );

  render(<AccountInspectionPanel account={account} onClose={jest.fn()} />);

  const history = await screen.findByRole('heading', { name: /Historial de novedades/ });
  await waitFor(() => expect(within(history.parentElement).getAllByRole('listitem')).toHaveLength(3));
  const entries = within(history.parentElement).getAllByRole('listitem');
  expect(entries[0]).toHaveTextContent('Contraseña actualizada');
  expect(entries[1]).toHaveTextContent('Barbero creado');
  expect(entries[1]).toHaveTextContent('Barbero Nuevo');
  expect(entries[2]).toHaveTextContent('Servicios actualizados');
  expect(screen.getByLabelText('2 novedades recientes')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('password_changed_at');
});

test('limits independent account history to its own profile and related service settings', async () => {
  mockAuditEntries.push(
    {
      id: 'other-independent',
      tenant_id: 'tenant-1',
      actor_name: 'Admin',
      actor_role: 'admin',
      action_type: 'independent.updated',
      details_before_after: { target_type: 'independent_profile', target_id: 'other-profile' },
      created_at: new Date().toISOString()
    },
    {
      id: 'own-independent',
      tenant_id: 'tenant-1',
      actor_name: 'Independiente',
      actor_role: 'independent',
      action_type: 'independent.updated',
      details_before_after: { target_type: 'independent_profile', target_id: 'independent-1' },
      created_at: new Date().toISOString()
    }
  );

  render(
    <AccountInspectionPanel
      account={{ ...account, id: 'independent-1', kind: 'independent', role: 'Independiente' }}
      onClose={jest.fn()}
    />
  );

  expect((await screen.findAllByText('Perfil independiente actualizado')).length).toBeGreaterThan(0);
  expect(screen.queryByText('other-independent')).not.toBeInTheDocument();
  expect(screen.getByText('1 en los últimos 7 días')).toBeInTheDocument();
  const history = screen.getByRole('heading', { name: /Historial de novedades/ });
  expect(within(history.parentElement).getAllByRole('listitem')).toHaveLength(1);
});
