import React, { act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DeveloperGlobalAccounts from './DeveloperGlobalAccounts';

const now = new Date(2026, 10, 23, 12).getTime();
const tenants = [{
  id: 'shop-1',
  nombreBarberia: 'Sede Central',
  estadoLicencia: 'Activa',
  authUserId: 'admin-user'
}];
const barbers = [{
  id: 'barber-1',
  nombre: 'Barbero Uno',
  sedeId: 'shop-1',
  authUserId: 'barber-user',
  active: true,
  billingCycleStartedAt: new Date(2026, 10, 1).toISOString(),
  billingCycleDays: 30
}];

const renderTable = (props = {}) => {
  const result = render(
    <DeveloperGlobalAccounts
      tenants={tenants}
      barbers={barbers}
      independentProfiles={[]}
      appointments={[
        {
          establecimientoId: 'shop-1',
          bookingEntityId: 'barber-1',
          fecha: '2026-11-12',
          estado: 'completada',
          precio: 25000
        },
        {
          establecimientoId: 'shop-1',
          bookingEntityId: 'barber-1',
          fecha: '2026-11-13',
          estado: 'cancelada',
          precio: 15000
        }
      ]}
      currentTime={now}
      canDelete
      onToggleStatus={jest.fn()}
      onHardDelete={jest.fn()}
      onViewTenant={jest.fn()}
      onViewIndependent={jest.fn()}
      onViewBarber={jest.fn()}
      {...props}
    />
  );
  fireEvent.click(screen.getByText('Control Global de Cuentas y Barberos'));
  return result;
};

test('developer accounts show monthly appointment counts and completed revenue', () => {
  renderTable();

  const barberRow = screen.getByRole('row', { name: /Barbero Uno/ });
  expect(barberRow).toHaveTextContent('Barbero');
  expect(barberRow).toHaveTextContent('2');
  expect(barberRow).toHaveTextContent(/25\.000/);
  expect(barberRow).toHaveTextContent('Sede Central');
});

test('developer tariff analysis is collapsed and can be expanded', () => {
  renderTable();

  const summary = screen.getByText('Análisis por sede y sugerencia de tarifa');
  const analysis = summary.closest('details');
  expect(analysis).not.toHaveAttribute('open');

  fireEvent.click(summary);

  expect(analysis).toHaveAttribute('open');
  expect(within(analysis).getByRole('table')).toBeInTheDocument();
});

test('developer can enable the self-management entitlement per site', async () => {
  const onToggleSelfManagementAccess = jest.fn().mockResolvedValue(undefined);
  renderTable({ onToggleSelfManagementAccess });

  const tenantRow = screen.getAllByRole('row', { name: /Sede Central/ })
    .find(row => within(row).queryByRole('button', { name: 'Activar permiso de autogestión para Sede Central' }));
  expect(tenantRow).toHaveTextContent('Autogestión / nivel superior: Deshabilitado');
  fireEvent.click(within(tenantRow).getByRole('button', {
    name: 'Activar permiso de autogestión para Sede Central'
  }));

  await waitFor(() => {
    expect(onToggleSelfManagementAccess).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tenant', id: 'shop-1' }),
      true
    );
  });
});

test('developer supply breakdown filters by month and estimates wholesale savings and profit', () => {
  renderTable({
    tenants: [{
      ...tenants[0],
      barberSupplies: [{
        id: 'shop-supply',
        name: 'Capa',
        category: 'Protección',
        quantity: 1,
        unitPrice: 8000,
        purchasedAt: '2026-11-18'
      }]
    }],
    barbers: [{
      ...barbers[0],
      barberSupplies: [{
        id: 'barber-supply',
        name: 'Pomada',
        category: 'Styling',
        quantity: 2,
        unitPrice: 10000,
        purchasedAt: '2026-11-12'
      }]
    }],
    independentProfiles: [{
      id: 'independent-1',
      nombreBarberia: 'Perfil Solista',
      propietario: 'Barbero Solista',
      estadoLicencia: 'Activa',
      sedeId: 'independent-1',
      barberSupplies: [{
        id: 'independent-supply',
        name: 'Aceite',
        category: 'Máquina',
        price: 5000,
        purchasedAt: '2026-11-20'
      }]
    }]
  });

  fireEvent.click(screen.getByRole('button', { name: 'Desglose de Insumos y Margen Mayorista' }));

  expect(screen.getByText('Gasto mensual total de la plataforma')).toBeInTheDocument();
  expect(screen.getByText('Capa')).toBeInTheDocument();
  expect(screen.getByText('Pomada')).toBeInTheDocument();
  expect(screen.getByText('Aceite')).toBeInTheDocument();
  expect(screen.getByText(/33\.000/)).toBeInTheDocument();
  expect(screen.getAllByText('Sede Central').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Perfil Solista').length).toBeGreaterThan(0);

  fireEvent.change(screen.getByLabelText('Mes del desglose de insumos'), {
    target: { value: '2026-10' }
  });
  expect(screen.getByText('No hay compras registradas para este mes.')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Mes del desglose de insumos'), {
    target: { value: '2026-11' }
  });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Costo mayorista unitario COP' }), {
    target: { value: '6000' }
  });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Precio sugerido de venta COP' }), {
    target: { value: '7000' }
  });

  expect(screen.getByLabelText('Ahorro estimado del usuario')).toHaveTextContent('5.000');
  expect(screen.getByLabelText('Ganancia potencial estimada del desarrollador')).toHaveTextContent('4.000');
});

test('supply intelligence filters day, month, and all-time purchases by barber account', () => {
  const adminSupply = {
    id: 'admin-supply',
    name: 'Capa',
    category: 'Protección',
    quantity: 1,
    price: 4000,
    purchasedAt: '2026-11-18'
  };
  renderTable({
    tenants: [{
      ...tenants[0],
      barberSupplies: [adminSupply]
    }],
    barbers: [
      {
        ...barbers[0],
        barberSupplies: [{
          id: 'barber-supply',
          name: 'Pomada',
          category: 'Styling',
          quantity: 2,
          unitPrice: 10000,
          purchasedAt: '2026-11-12'
        }]
      },
      {
        id: 'admin-barber',
        nombre: 'Admin Atiende',
        sedeId: 'shop-1',
        authUserId: 'admin-user',
        esBarberoAdministrador: true,
        barberSupplies: [adminSupply]
      }
    ],
    independentProfiles: [{
      id: 'independent-1',
      nombreBarberia: 'Perfil Solista',
      propietario: 'Barbero Solista',
      estadoLicencia: 'Activa',
      sedeId: 'independent-1',
      barberSupplies: [{
        id: 'independent-supply',
        name: 'Aceite',
        quantity: 1,
        price: 5000,
        purchasedAt: '2026-10-20'
      }]
    }]
  });

  fireEvent.click(screen.getByRole('button', { name: 'Inteligencia Agregada de Insumos (Consumo de Red)' }));

  expect(screen.getByText(/24\.000/)).toBeInTheDocument();
  expect(screen.getByText(/Administrador · Barbero de sede/)).toBeInTheDocument();
  expect(screen.getByText('2026-11-12')).toBeInTheDocument();
  expect(screen.getByText('2026-11-18')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Periodo de inteligencia de insumos'), {
    target: { value: 'day' }
  });
  fireEvent.change(screen.getByLabelText('Día de inteligencia de insumos'), {
    target: { value: '2026-11-18' }
  });
  expect(screen.getAllByText(/4\.000/).length).toBeGreaterThan(0);

  fireEvent.change(screen.getByLabelText('Periodo de inteligencia de insumos'), {
    target: { value: 'all_time' }
  });
  expect(screen.getByText(/29\.000/)).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Periodo de inteligencia de insumos'), {
    target: { value: 'month' }
  });
  fireEvent.change(screen.getByLabelText('Mes de inteligencia de insumos'), {
    target: { value: '2026-10' }
  });
  expect(screen.getAllByText(/5\.000/).length).toBeGreaterThan(0);
  fireEvent.change(screen.getByLabelText('Mes de inteligencia de insumos'), {
    target: { value: '2026-11' }
  });
  fireEvent.change(screen.getByLabelText('Precio proveedor COP Barbero Uno Pomada'), {
    target: { value: '8000' }
  });
  fireEvent.change(screen.getByLabelText('Precio sugerido COP Barbero Uno Pomada'), {
    target: { value: '9000' }
  });
  expect(screen.getByLabelText('Ahorro estimado Barbero Uno Pomada')).toHaveTextContent('2.000');
  expect(screen.getByLabelText('Margen estimado desarrollador Barbero Uno Pomada')).toHaveTextContent('2.000');
});

test('filter finds accounts by linked site', () => {
  renderTable();

  fireEvent.change(screen.getByRole('searchbox', { name: 'Filtrar cuentas por nombre, responsable o correo' }), {
    target: { value: 'Sede Central' }
  });

  expect(screen.getByRole('row', { name: /Barbero Uno/ })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Administrador de barbería/ })).toBeInTheDocument();
});

test('global account filters match account type, responsible email, and active state', () => {
  renderTable({
    tenants: [{
      ...tenants[0],
      dueno: 'María Gómez',
      email: 'maria@example.com'
    }],
    independentProfiles: [{
      id: 'independent-1',
      nombreBarberia: 'Perfil Solista',
      propietario: 'Barbero Solista',
      estadoLicencia: 'Activa',
      sedeId: 'independent-1'
    }]
  });

  fireEvent.change(screen.getByRole('searchbox', { name: 'Filtrar cuentas por nombre, responsable o correo' }), {
    target: { value: 'maria@example.com' }
  });
  expect(screen.getByRole('row', { name: /Administrador de barbería/ })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Filtrar cuentas por nombre, responsable o correo' }), {
    target: { value: '' }
  });
  fireEvent.change(screen.getByLabelText('Tipo de cuenta'), { target: { value: 'independent' } });
  const independentRow = screen.getAllByRole('row', { name: /Perfil Solista/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  expect(independentRow).toHaveTextContent('Independiente');
  expect(screen.queryByRole('row', { name: /Administrador de barbería/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Estado de cuenta'), { target: { value: 'inactive' } });
  expect(screen.getByRole('row', { name: /No hay cuentas que coincidan/ })).toBeInTheDocument();
});

test('developer account list deduplicates identities and formats recognized roles', () => {
  const independentProfile = {
    id: 'independent-duplicate',
    nombreBarberia: 'Perfil Solista',
    role: 'independent',
    estadoLicencia: 'Activa'
  };
  renderTable({
    tenants: [
      { ...tenants[0], role: 'admin' },
      { id: 'developer-account', nombreBarberia: 'Cuenta Desarrollador', role: 'developer' }
    ],
    barbers: [{ ...barbers[0], role: 'barber' }],
    independentProfiles: [independentProfile, { ...independentProfile }]
  });

  const independentRows = screen.getAllByRole('row', { name: /Perfil Solista/ })
    .filter(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  expect(independentRows).toHaveLength(1);
  expect(independentRows[0]).toHaveTextContent('Independiente');
  const tenantRow = screen.getAllByRole('row', { name: /Sede Central/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  const barberRow = screen.getAllByRole('row', { name: /Barbero Uno/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  const developerRow = screen.getAllByRole('row', { name: /Cuenta Desarrollador/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  expect(tenantRow).toHaveTextContent('Admin de barbería');
  expect(barberRow).toHaveTextContent('Barbero');
  expect(developerRow).toHaveTextContent('Desarrollador');
});

test('definitive deletion is hidden unless enabled and requires both confirmations', async () => {
  const onHardDelete = jest.fn().mockResolvedValue(undefined);
  const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const promptSpy = jest.spyOn(window, 'prompt').mockReturnValue('ELIMINAR');
  const { unmount } = renderTable({ canDelete: true, onHardDelete });

  const deleteButton = screen.getAllByRole('button', { name: 'Eliminar definitivamente' })[0];
  fireEvent.click(deleteButton);
  await waitFor(() => expect(onHardDelete).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(deleteButton).not.toBeDisabled());
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(promptSpy).toHaveBeenCalledWith('Para confirmar, escribe ELIMINAR:');

  confirmSpy.mockRestore();
  promptSpy.mockRestore();
  unmount();
  renderTable({ canDelete: false });
  expect(screen.queryByRole('button', { name: 'Eliminar definitivamente' })).not.toBeInTheDocument();
});

test('an annulled barber without an Auth user can still be definitively deleted', async () => {
  const onHardDelete = jest.fn().mockResolvedValue(undefined);
  const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const promptSpy = jest.spyOn(window, 'prompt').mockReturnValue('ELIMINAR');
  renderTable({
    barbers: [{ ...barbers[0], authUserId: null, active: false }],
    onHardDelete
  });

  const barberRow = screen.getByRole('row', { name: /Barbero Uno/ });
  expect(barberRow).toHaveTextContent('Anulado');
  const deleteButton = screen.getAllByRole('button', { name: 'Eliminar definitivamente' })[1];
  fireEvent.click(deleteButton);
  expect(deleteButton).toBeDisabled();

  await waitFor(() => expect(onHardDelete).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'barber', id: 'barber-1', userId: null })
  ));
  await waitFor(() => expect(deleteButton).not.toBeDisabled());
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(promptSpy).toHaveBeenCalledWith('Para confirmar, escribe ELIMINAR:');
  confirmSpy.mockRestore();
  promptSpy.mockRestore();
});

test('definitive deletion reactivates its button when the request fails', async () => {
  const onHardDelete = jest.fn().mockRejectedValue(new Error('No se pudo eliminar.'));
  const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const promptSpy = jest.spyOn(window, 'prompt').mockReturnValue('ELIMINAR');
  const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {});
  renderTable({ onHardDelete });

  const deleteButton = screen.getAllByRole('button', { name: 'Eliminar definitivamente' })[0];
  fireEvent.click(deleteButton);
  expect(deleteButton).toBeDisabled();

  await waitFor(() => expect(deleteButton).not.toBeDisabled());
  expect(alertSpy).toHaveBeenCalledWith('No se pudo eliminar.');
  confirmSpy.mockRestore();
  promptSpy.mockRestore();
  alertSpy.mockRestore();
});

test('developer renewal sends the selected finite duration for the exact account', async () => {
  const onRenewSubscription = jest.fn().mockResolvedValue(undefined);
  renderTable({ onRenewSubscription });

  const barberRow = screen.getByRole('row', { name: /Barbero Uno/ });
  fireEvent.change(screen.getByLabelText('Plan para Barbero Uno'), {
    target: { value: '60' }
  });
  fireEvent.click(within(barberRow).getByRole('button', { name: 'Aplicar / renovar' }));

  await waitFor(() => expect(onRenewSubscription).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'barber', id: 'barber-1' }),
    { subscriptionDays: 60, isIndefinite: false }
  ));
  await waitFor(() => expect(within(barberRow).getByRole('button', { name: 'Aplicar / renovar' })).not.toBeDisabled());
});

test('developer renewal shows the database error details and restores the action button', async () => {
  const onRenewSubscription = jest.fn().mockRejectedValue({
    message: 'No se pudo actualizar tenants.',
    details: 'new row violates row-level security policy',
    code: '42501'
  });
  const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {});
  renderTable({ onRenewSubscription });

  const shopRow = screen.getByRole('row', { name: /Administrador de barbería/ });
  const renewButton = within(shopRow).getByRole('button', { name: 'Aplicar / renovar' });
  await act(async () => {
    fireEvent.click(renewButton);
    await Promise.resolve();
  });

  await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(
    'No se pudo aplicar o renovar la cuenta:\nNo se pudo actualizar tenants.\nDetalle: new row violates row-level security policy\nCódigo: 42501'
  ));
  await waitFor(() => expect(renewButton).not.toBeDisabled());
  alertSpy.mockRestore();
});

test('SaaS plan renewal applies its duration, barber cap, and price to the selected shop only', async () => {
  const onRenewSubscription = jest.fn().mockResolvedValue(undefined);
  renderTable({
    tenants: [{ ...tenants[0], maxBarbers: 4, priceCop: 50000 }],
    saasPlans: [{
      id: 'plan-shop-pro',
      name: 'Sede Pro',
      target_role: 'barbershop',
      duration_days: 90,
      max_barbers: 8,
      price_cop: 125000
    }],
    onRenewSubscription
  });

  const shopRow = screen.getByRole('row', { name: /Administrador de barbería/ });
  fireEvent.change(screen.getByLabelText('Plan SaaS para Sede Central'), {
    target: { value: 'plan-shop-pro' }
  });
  fireEvent.click(within(shopRow).getByRole('button', { name: 'Aplicar / renovar' }));

  await waitFor(() => expect(onRenewSubscription).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'tenant', id: 'shop-1' }),
    {
      subscriptionDays: 90,
      isIndefinite: false,
      saasPlanId: 'plan-shop-pro',
      saasPlanName: 'Sede Pro',
      maxBarbers: 8,
      priceCop: 125000,
      quickTurnEnabled: false
    }
  ));
  await waitFor(() => expect(within(shopRow).getByRole('button', { name: 'Aplicar / renovar' })).not.toBeDisabled());
});

test('developer accounts show exact expiration dates and inactivity notices', () => {
  renderTable({
    tenants: [{
      ...tenants[0],
      expiresAt: '2026-12-01T12:00:00.000Z',
      isIndefinite: false,
      createdAt: new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString(),
      lastActiveAt: new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString()
    }]
  });

  expect(screen.getByRole('row', { name: /Administrador de barbería/ })).toHaveTextContent('01/12/2026');
  expect(screen.getByRole('status')).toHaveTextContent('Sede Central');
});

test('Ver opens the selected account inspection instead of entering its panel', async () => {
  const onViewTenant = jest.fn();
  renderTable({ onViewTenant });

  const barberRow = screen.getByRole('row', { name: /Barbero Uno/ });
  fireEvent.click(within(barberRow).getByRole('button', { name: 'Ver' }));

  expect(await screen.findByRole('dialog', { name: /Inspección: Barbero Uno/ })).toBeInTheDocument();
  expect(onViewTenant).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(/requiere una conexión configurada con Supabase/i);
});

test('Entrar routes linked barbers, venue admins, and independent profiles to their respective views', () => {
  const onViewBarber = jest.fn();
  const onViewTenant = jest.fn();
  const onViewIndependent = jest.fn();
  const independentProfile = {
    id: 'independent-1',
    nombre: 'Barbero Independiente',
    propietario: 'Barbero Independiente',
    estadoLicencia: 'Activa',
    isIndefinite: true
  };
  renderTable({
    independentProfiles: [independentProfile],
    onViewBarber,
    onViewTenant,
    onViewIndependent
  });

  fireEvent.click(within(screen.getByRole('row', { name: /Barbero Uno/ })).getByRole('button', { name: 'Entrar' }));
  fireEvent.click(within(screen.getByRole('row', { name: /Administrador de barbería/ })).getByRole('button', { name: 'Entrar' }));
  const independentAccountRow = screen.getAllByRole('row', { name: /Barbero Independiente/ })
    .find(row => within(row).queryByRole('button', { name: 'Entrar' }));
  fireEvent.click(within(independentAccountRow).getByRole('button', { name: 'Entrar' }));

  expect(onViewBarber).toHaveBeenCalledWith(expect.objectContaining({ id: 'barber-1', sedeId: 'shop-1' }));
  expect(onViewTenant).toHaveBeenCalledWith(expect.objectContaining({ id: 'shop-1' }));
  expect(onViewIndependent).toHaveBeenCalledWith(expect.objectContaining({ id: 'independent-1' }));
});

test('developer can toggle the production shield from global accounts', () => {
  const onToggleProductionShield = jest.fn();
  renderTable({ onToggleProductionShield, productionShieldEnabled: false });

  const shield = screen.getByRole('switch', { name: 'Escudo de Producción Real' });
  expect(shield).not.toBeChecked();
  fireEvent.click(shield);
  expect(onToggleProductionShield).toHaveBeenCalledTimes(1);
});

test('quick-turn options are account-specific and apply with the renewal action', async () => {
  const onRenewSubscription = jest.fn().mockResolvedValue(undefined);
  renderTable({
    saasModuleOptions: [{
      key: 'quickTurn',
      label: 'Turno rápido / cobro sin cita',
      roles: ['barbershop', 'independent']
    }],
    independentProfiles: [{
      id: 'indep-1',
      nombreBarberia: 'Perfil Solista',
      propietario: 'Barbero Solista',
      estadoLicencia: 'Activa',
      sedeId: 'indep-1',
      isIndefinite: true
    }],
    onRenewSubscription
  });

  const shopQuickTurn = screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Sede Central'
  });
  const independentQuickTurn = screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Perfil Solista'
  });
  expect(shopQuickTurn).toHaveValue('hidden');
  expect(independentQuickTurn).toHaveValue('hidden');

  fireEvent.change(shopQuickTurn, { target: { value: 'active' } });
  expect(onRenewSubscription).not.toHaveBeenCalled();
  const shopRow = screen.getByRole('row', { name: /Administrador de barbería/ });
  fireEvent.click(within(shopRow).getByRole('button', { name: 'Aplicar / renovar' }));
  await waitFor(() => expect(onRenewSubscription).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ kind: 'tenant', id: 'shop-1' }),
    expect.objectContaining({ quickTurnEnabled: true })
  ));

  fireEvent.change(independentQuickTurn, { target: { value: 'active' } });
  const independentRow = screen.getAllByRole('row', { name: /Perfil Solista/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  fireEvent.click(within(independentRow).getByRole('button', { name: 'Aplicar / renovar' }));
  await waitFor(() => expect(onRenewSubscription).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ kind: 'independent', id: 'indep-1' }),
    expect.objectContaining({ quickTurnEnabled: true })
  ));
});

test('developer exemption control applies to shops and independent profiles, not managed barbers', async () => {
  const onToggleAutoExpirationExempt = jest.fn().mockResolvedValue(undefined);
  renderTable({
    independentProfiles: [{
      id: 'indep-1',
      nombreBarberia: 'Perfil Solista',
      propietario: 'Barbero Solista',
      estadoLicencia: 'Activa',
      sedeId: 'indep-1',
      auto_expiration_exempt: false
    }],
    onToggleAutoExpirationExempt
  });

  const shopExemption = screen.getByRole('checkbox', { name: 'Exento de corte automático para Sede Central' });
  const independentExemption = screen.getByRole('checkbox', { name: 'Exento de corte automático para Perfil Solista' });
  expect(screen.queryByRole('checkbox', { name: 'Exento de corte automático para Barbero Uno' })).not.toBeInTheDocument();

  fireEvent.click(independentExemption);
  await waitFor(() => expect(onToggleAutoExpirationExempt).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'independent', id: 'indep-1' }),
    true
  ));
  await waitFor(() => expect(independentExemption).not.toBeDisabled());
  expect(shopExemption).not.toBeChecked();
});
