import { act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App, {
  getSaasPlanComponents,
  normalizeSaasModules,
  normalizeUserProfileFields,
  publicCatalogTenantIsActive,
  shouldShowDeveloperAccount
} from './App';

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  jest.spyOn(window, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState({}, '', '/');
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  } else {
    delete navigator.clipboard;
  }
});

test('el catálogo público acepta sedes activas aunque el escudo omita su estado y respeta pausas y bloqueos explícitos', () => {
  expect(publicCatalogTenantIsActive({ id: 'shop-1' })).toBe(true);
  expect(publicCatalogTenantIsActive({ license_status: 'active', developer_blocked: false })).toBe(true);
  expect(publicCatalogTenantIsActive({ license_status: 'paused', developer_blocked: false })).toBe(false);
  expect(publicCatalogTenantIsActive({ license_status: 'active', developer_blocked: true })).toBe(false);
});

const iniciarSesion = (usuario, clave) => {
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }));
  fireEvent.change(screen.getByPlaceholderText('Ej: admin, elkin, independiente'), { target: { value: usuario } });
  fireEvent.change(screen.getByPlaceholderText('••••••••'), { target: { value: clave } });
  fireEvent.click(screen.getByRole('button', { name: 'Validar Sesión' }));
};

test('normaliza los booleanos del perfil sin serializar el estado de autogestión', () => {
  const profileFields = normalizeUserProfileFields({
    barber_self_management: {
      enabled: true,
      hidden: false,
      expiresAt: '2026-12-31T00:00:00.000Z'
    },
    out_of_hours_paused: false,
    show_chair_rent: 'true',
    independent_warning_until: '2026-12-31T00:00:00.000Z',
    chair_rent_type: 'monthly'
  });

  expect(profileFields).toEqual({
    barber_self_management: true,
    out_of_hours_paused: false,
    show_chair_rent: true,
    independent_warning_until: '2026-12-31T00:00:00.000Z',
    chair_rent_type: 'monthly'
  });
  expect(typeof profileFields.barber_self_management).toBe('boolean');
});

test('aplica los perfiles base Premium y Básico y conserva compatibilidad con nombres existentes', () => {
  const basic = getSaasPlanComponents({ name: 'Perfil Independiente Básico' }, 'independent');
  expect(basic).toMatchObject({
    tier: 'basic',
    profile: 'basic',
    uiMode: 'basic',
    suppliesEnabled: false
  });
  expect(basic.modules.quickTurn).toBe('active');
  expect(basic.modules.incomeConsolidation).toBe('hidden');
  const superior = getSaasPlanComponents({ name: 'Perfil Independiente Superior' }, 'independent');
  expect(superior).toMatchObject({
    tier: 'superior',
    profile: 'premium',
    uiMode: 'full',
    suppliesEnabled: true
  });
  expect(superior.modules.quickTurn).toBe('active');
  expect(superior.modules.incomeConsolidation).toBe('active');
  expect(getSaasPlanComponents({ name: 'ADM Básico' }, 'barbershop')).toMatchObject({
    tier: 'basic',
    uiMode: 'basic',
    suppliesEnabled: false
  });
});

test('respeta los componentes guardados en cada plan sin perder el nivel del nombre', () => {
  expect(getSaasPlanComponents({
    name: 'Perfil Independiente Básico',
    components: { fullInterface: true, suppliesEnabled: true, modules: { quickTurn: false, dailyClosing: true } }
  }, 'independent')).toMatchObject({
    tier: 'basic',
    uiMode: 'full',
    suppliesEnabled: true,
    modules: { quickTurn: 'hidden', dailyClosing: 'active', incomeConsolidation: 'hidden' }
  });
  expect(getSaasPlanComponents({
    name: 'Perfil Independiente Superior',
    components: { fullInterface: false, suppliesEnabled: false }
  }, 'independent')).toMatchObject({
    tier: 'superior',
    uiMode: 'basic',
    suppliesEnabled: false
  });
});

test('normaliza estados antiguos y conserva estados guardados; los módulos nuevos ausentes quedan ocultos', () => {
  expect(normalizeSaasModules({
    quickTurn: true,
    adminAsBarber: false,
    dailyClosing: 'locked',
    incomeConsolidation: 'active',
    shareBookingLink: null
  })).toMatchObject({
    quickTurn: 'active',
    adminAsBarber: 'hidden',
    dailyClosing: 'locked',
    incomeConsolidation: 'active',
    shareBookingLink: 'hidden'
  });
  expect(normalizeSaasModules(null, true).incomeConsolidation).toBe('hidden');
  expect(normalizeSaasModules(null, true).quickTurn).toBe('active');
  expect(normalizeSaasModules(null, true).clientPortfolio).toBe('hidden');
  expect(normalizeSaasModules(null, true).savingsGoals).toBe('hidden');
});

test('muestra la cuenta del desarrollador por decisión manual o dentro de los dos días de vencimiento', () => {
  const now = new Date('2026-12-01T12:00:00.000Z').getTime();
  expect(shouldShowDeveloperAccount({
    expiresAt: new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString()
  }, now)).toBe(true);
  expect(shouldShowDeveloperAccount({
    expiresAt: new Date(now + 3 * 24 * 60 * 60 * 1000).toISOString()
  }, now)).toBe(false);
  expect(shouldShowDeveloperAccount({
    expiresAt: new Date(now - 1).toISOString()
  }, now)).toBe(false);
  expect(shouldShowDeveloperAccount({
    app_settings: { developerAccountVisible: true },
    isIndefinite: true
  }, now)).toBe(true);
  expect(shouldShowDeveloperAccount({
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    app_settings: {
      developerAccountVisible: false,
      developerAccountVisibilityManuallySet: true
    }
  }, now)).toBe(false);
  expect(shouldShowDeveloperAccount({
    expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    app_settings: { developerAccountVisible: false }
  }, now)).toBe(true);
});

test('la orden manual de ocultar prevalece al vencimiento próximo y permanece tras recargar', async () => {
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-visibility',
    nombreBarberia: 'Sede Visibilidad',
    estadoLicencia: 'Activa',
    expiresAt,
    isIndefinite: false,
    app_settings: {
      developerAccountVisible: true,
      developerAccountVisibilityManuallySet: true
    }
  }]));

  const firstRender = render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  const visibilitySwitch = screen.getByRole('checkbox', {
    name: 'Mostrar manualmente la cuenta del desarrollador para Sede Visibilidad'
  });
  fireEvent.click(visibilitySwitch);

  await waitFor(() => {
    expect(screen.getByText('Oculta por decisión del desarrollador')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('gol_cut_tenants'))[0].app_settings)
      .toMatchObject({
        developerAccountVisible: false,
        developerAccountVisibilityManuallySet: true
      });
  });
  firstRender.unmount();

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  expect(screen.getByRole('checkbox', {
    name: 'Mostrar manualmente la cuenta del desarrollador para Sede Visibilidad'
  })).not.toBeChecked();
  expect(screen.getByText('Oculta por decisión del desarrollador')).toBeInTheDocument();
});

test('el desarrollador puede seleccionar los módulos incluidos en un plan SaaS', () => {
  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  fireEvent.change(screen.getByLabelText('Rol objetivo del plan'), {
    target: { value: 'independent' }
  });
  fireEvent.change(screen.getByLabelText('Nombre del plan SaaS'), {
    target: { value: 'Perfil Independiente Superior' }
  });

  const previousMonth = screen.getByRole('combobox', { name: 'Estado de Consolidado del mes anterior del plan' });
  const shareBookingLink = screen.getByRole('combobox', { name: 'Estado de Compartir enlace por WhatsApp o Instagram del plan' });
  const clientPortfolio = screen.getByRole('combobox', { name: 'Estado de Cartera y notas de cliente del plan' });
  const savingsGoals = screen.getByRole('combobox', { name: 'Estado de Metas y bolsillos de ahorro del plan' });
  const supplies = screen.getByRole('checkbox', { name: 'Espacio de insumos del plan' });
  expect(previousMonth).toHaveValue('hidden');
  expect(shareBookingLink).toHaveValue('hidden');
  expect(clientPortfolio).toHaveValue('hidden');
  expect(savingsGoals).toHaveValue('hidden');
  expect(supplies).not.toBeChecked();

  fireEvent.change(previousMonth, { target: { value: 'locked' } });
  fireEvent.change(shareBookingLink, { target: { value: 'active' } });
  fireEvent.change(clientPortfolio, { target: { value: 'active' } });
  fireEvent.change(savingsGoals, { target: { value: 'locked' } });
  fireEvent.click(supplies);
  expect(previousMonth).toHaveValue('locked');
  expect(shareBookingLink).toHaveValue('active');
  expect(clientPortfolio).toHaveValue('active');
  expect(savingsGoals).toHaveValue('locked');
  expect(supplies).toBeChecked();

  fireEvent.change(screen.getByLabelText('Rol objetivo del plan'), {
    target: { value: 'barbershop' }
  });
  expect(screen.getByRole('combobox', {
    name: 'Estado de Incentivos para barberos y sillas del plan'
  })).toHaveValue('hidden');
  expect(screen.getByRole('combobox', {
    name: 'Estado de Motiladas para administrador del plan'
  })).toHaveValue('active');
  expect(screen.queryByRole('combobox', {
    name: 'Estado de Ver mis ingresos del plan'
  })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', {
    name: 'Estado de Cartera y notas de cliente del plan'
  })).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Nombre del plan SaaS'), {
    target: { value: 'ADM Básico' }
  });
  expect(screen.getByRole('combobox', {
    name: 'Estado de Incentivos para barberos y sillas del plan'
  })).toHaveValue('hidden');
  expect(screen.getByRole('region', { name: 'Perfil Básico del plan' }))
    .toHaveTextContent('crear barberos y administrar sillas');
});

test('el desarrollador puede cambiar entre perfiles SaaS y personalizar sus beneficios sin cambiar el perfil', () => {
  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  const profile = screen.getByLabelText('Perfil base del plan');
  const adminAsBarber = screen.getByRole('combobox', {
    name: 'Estado de Motiladas para administrador del plan'
  });
  const inventory = screen.getByRole('combobox', {
    name: 'Estado de Inventario del plan'
  });

  fireEvent.change(profile, { target: { value: 'premium' } });
  expect(adminAsBarber).toHaveValue('active');
  expect(inventory).toHaveValue('active');
  fireEvent.change(inventory, { target: { value: 'hidden' } });
  expect(profile).toHaveValue('premium');
  expect(adminAsBarber).toHaveValue('active');
  expect(inventory).toHaveValue('hidden');

  fireEvent.change(profile, { target: { value: 'basic' } });
  expect(adminAsBarber).toHaveValue('active');
  expect(inventory).toHaveValue('hidden');
  fireEvent.change(profile, { target: { value: 'personal' } });
  expect(adminAsBarber).toHaveValue('hidden');
  expect(inventory).toHaveValue('hidden');
});

test('crea sedes y perfiles independientes con estados modulares por defecto y configurados', async () => {
  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  fireEvent.change(screen.getByLabelText('Estado de Incentivos para barberos y sillas para sede nueva'), {
    target: { value: 'locked' }
  });
  fireEvent.change(screen.getByLabelText('Correo de acceso del administrador'), { target: { value: 'sede.triestado@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('Contraseña admin'), { target: { value: 'securepass' } });
  fireEvent.change(screen.getByLabelText('Barberos incluidos para sede'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Precio sede COP'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Registrar Barbería SaaS' }));

  await waitFor(() => {
    const newTenant = JSON.parse(localStorage.getItem('gol_cut_tenants'))
      .find(tenant => tenant.usernameAdmin === 'sede.triestado');
    expect(newTenant.nombreBarberia).toBe('Barbería sede.triestado');
    expect(newTenant.dueno).toBe('sede.triestado');
    expect(newTenant.maxBarbers).toBe(1);
    expect(newTenant.priceCop).toBe(0);
    expect(newTenant.estadoLicencia).toBe('Activa');
    expect(newTenant.auto_expiration_exempt).toBe(false);
    expect(newTenant.autoSubscriptionLocked).toBe(false);
    expect(newTenant.subscription_expires_at).toBe(newTenant.expiresAt);
    expect(newTenant.modules).toMatchObject({
      barberIncentives: 'locked',
      inventory: 'hidden'
    });
  });

  fireEvent.change(screen.getByLabelText('Estado de Compartir enlace por WhatsApp o Instagram para perfil independiente nuevo'), {
    target: { value: 'active' }
  });
  fireEvent.change(screen.getByLabelText('Correo de acceso independiente'), { target: { value: 'perfiltriestado@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('Contraseña'), { target: { value: 'securepass' } });
  fireEvent.change(screen.getByLabelText('Barberos incluidos independiente'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Precio independiente COP'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear Perfil Independiente Nuevo' }));

  await waitFor(() => {
    const newProfile = JSON.parse(localStorage.getItem('gol_cut_perfiles_independientes'))
      .find(profile => profile.username === 'perfiltriestado');
    expect(newProfile.nombreBarberia).toBe('Perfil de perfiltriestado');
    expect(newProfile.propietario).toBe('perfiltriestado');
    expect(newProfile.maxBarbers).toBe(1);
    expect(newProfile.priceCop).toBe(0);
    expect(newProfile.accessBlocked).toBe(false);
    expect(newProfile.auto_expiration_exempt).toBe(false);
    expect(newProfile.autoSubscriptionLocked).toBe(false);
    expect(newProfile.subscription_expires_at).toBe(newProfile.expiresAt);
    expect(newProfile.modules).toMatchObject({
      shareBookingLink: 'active',
      incomeConsolidation: 'hidden'
    });
  });
});

test('el desarrollador guarda perfil y beneficios SaaS para una sede y un independiente', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-profile-edit',
    nombreBarberia: 'Sede Perfil',
    estadoLicencia: 'Activa',
    isIndefinite: true
  }]));
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-profile-edit',
    sedeId: 'independent-profile-edit',
    nombreBarberia: 'Independiente Perfil',
    propietario: 'Barbero Solo',
    estadoLicencia: 'Activa',
    isIndefinite: true
  }]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  fireEvent.click(screen.getAllByRole('button', { name: 'Plan / interfaz' })[0]);
  fireEvent.change(screen.getByRole('combobox', { name: 'Perfil de acceso de Sede Perfil' }), {
    target: { value: 'basic' }
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Estado de Inventario de Sede Perfil' }), {
    target: { value: 'active' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar membresía' }));

  await waitFor(() => {
    const savedTenant = JSON.parse(localStorage.getItem('gol_cut_tenants'))
      .find(account => account.id === 'shop-profile-edit');
    expect(savedTenant.app_settings.saasMembership).toMatchObject({
      profile: 'basic',
      uiMode: 'basic',
      modules: { inventory: 'active' }
    });
  });

  fireEvent.click(screen.getAllByRole('button', { name: 'Plan / interfaz' })[1]);
  fireEvent.change(screen.getByRole('combobox', { name: 'Perfil de acceso de Independiente Perfil' }), {
    target: { value: 'premium' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar membresía' }));

  await waitFor(() => {
    const savedIndependent = JSON.parse(localStorage.getItem('gol_cut_perfiles_independientes'))
      .find(account => account.id === 'independent-profile-edit');
    expect(savedIndependent.app_settings.saasMembership).toMatchObject({
      profile: 'premium',
      uiMode: 'full',
      modules: { incomeConsolidation: 'active' }
    });
  });
});

test('el canje de PIN muestra solo barberías ADM y perfiles independientes', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-1',
    nombreBarberia: 'Barbería ADM',
    estadoLicencia: 'Activa',
    usernameAdmin: 'admin',
    passwordAdmin: 'admin123'
  }]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([{
    id: 'barber-1',
    nombre: 'Barbero normal',
    username: 'barbero',
    sedeId: 'shop-1'
  }]));
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-1',
    nombreBarberia: 'Perfil independiente',
    propietario: 'Barbero solo',
    estadoLicencia: 'Activa',
    username: 'solo'
  }]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  const activationTarget = screen.getByLabelText('Cuenta para activar');
  const targetNames = Array.from(activationTarget.options).map(option => option.textContent);
  expect(targetNames).toEqual(expect.arrayContaining([
    expect.stringContaining('Barbería ADM'),
    expect.stringContaining('Perfil independiente')
  ]));
  expect(targetNames.some(name => name.includes('Barbero normal'))).toBe(false);

  const newsSummary = screen.getByText(/Novedades de barberos/);
  const newsSection = newsSummary.closest('details');
  expect(newsSection).not.toHaveAttribute('open');
  fireEvent.click(newsSummary);
  expect(newsSection).toHaveAttribute('open');
});

test('el administrador solo administra autogestión de barberos con permiso habilitado para la sede', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-1',
    nombreBarberia: 'Sede Central',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    barberSelfManagementEnabled: true,
    usernameAdmin: 'admin',
    passwordAdmin: 'admin123'
  }]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([{
    id: 'barber-1',
    nombre: 'Barbero Uno',
    username: 'barbero',
    sedeId: 'shop-1',
    active: true,
    barberSelfManagement: { enabled: false, hidden: false, paused: false, blocked: false }
  }]));

  render(<App />);
  iniciarSesion('admin', 'admin123');
  fireEvent.click(screen.getByRole('button', { name: 'Barberos & Sillas' }));

  const permissionSwitch = screen.getByRole('checkbox', {
    name: 'Autogestión / nivel superior para Barbero Uno'
  });
  expect(permissionSwitch).not.toBeChecked();
  fireEvent.click(permissionSwitch);

  await waitFor(() => expect(permissionSwitch).toBeChecked());
  expect(JSON.parse(localStorage.getItem('gol_cut_profile_overrides_v1'))['barber-1'].barber_self_management)
    .toEqual(expect.objectContaining({ enabled: true }));
});

test('oculta el control individual si el desarrollador no habilitó el permiso de sede', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-1',
    nombreBarberia: 'Sede Central',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    barberSelfManagementEnabled: false,
    usernameAdmin: 'admin',
    passwordAdmin: 'admin123'
  }]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([{
    id: 'barber-1',
    nombre: 'Barbero Uno',
    username: 'barbero',
    sedeId: 'shop-1',
    active: true
  }]));

  render(<App />);
  iniciarSesion('admin', 'admin123');
  fireEvent.click(screen.getByRole('button', { name: 'Barberos & Sillas' }));

  expect(screen.queryByRole('checkbox', {
    name: 'Autogestión / nivel superior para Barbero Uno'
  })).not.toBeInTheDocument();
  expect(screen.getByText('El permiso de autogestión / nivel superior está deshabilitado por el desarrollador para esta sede.')).toBeInTheDocument();
});

test('el desarrollador persiste y ve el permiso de autogestión en la sede', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-1',
    nombreBarberia: 'Sede Central',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    barberSelfManagementEnabled: false
  }]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  fireEvent.click(screen.getByRole('button', {
    name: 'Activar permiso de autogestión para Sede Central'
  }));

  await waitFor(() => {
    expect(screen.getByText('Autogestión / nivel superior: Habilitado')).toBeInTheDocument();
  });
  expect(JSON.parse(localStorage.getItem('gol_cut_tenant_self_management_permissions_v1'))['shop-1']).toBe(true);
});

test('el bloqueo manual alterna a activa sin conservar un bloqueo automático obsoleto', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-manual-lock',
    nombreBarberia: 'Sede con vigencia',
    estadoLicencia: 'Activa',
    authUserId: 'admin-manual-lock',
    isIndefinite: false,
    expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    subscription_expires_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    autoSubscriptionLocked: true
  }]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  fireEvent.click(screen.getByText('Control Global de Cuentas y Barberos'));

  const row = screen.getAllByRole('row', { name: /Sede con vigencia/ })
    .find(candidate => within(candidate).queryByRole('button', {
      name: 'Bloquear cuenta Sede con vigencia'
    }));
  expect(within(row).getByText('Bloqueo automático')).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Bloquear cuenta Sede con vigencia' }));
  await waitFor(() => expect(within(row).getByText('Bloqueada manualmente')).toBeInTheDocument());

  const lockedRow = screen.getAllByRole('row', { name: /Sede con vigencia/ })
    .find(candidate => within(candidate).queryByRole('button', {
      name: 'Desbloquear cuenta Sede con vigencia'
    }));
  const unlockButton = within(lockedRow).getByRole('button', { name: 'Desbloquear cuenta Sede con vigencia' });
  await waitFor(() => expect(unlockButton).toBeEnabled());
  fireEvent.click(unlockButton);
  await waitFor(() => expect(within(lockedRow).getAllByRole('cell')[3]).toHaveTextContent('Activo'));
  expect(within(lockedRow).queryByText('Bloqueo automático')).not.toBeInTheDocument();
});

test('mantiene el nombre de la plataforma independiente del nombre de la sede', () => {
  localStorage.setItem('gol_cut_dev_config', JSON.stringify({ nombrePlataforma: 'PLATAFORMA ELEGANTE' }));
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    { id: 'sede-1', nombreBarberia: 'Barbería del Administrador', estadoLicencia: 'Activa', diasRestantes: 30 }
  ]));

  render(<App />);

  expect(screen.getByRole('heading', { name: 'PLATAFORMA ELEGANTE' })).toBeInTheDocument();
  expect(document.title).toBe('PLATAFORMA ELEGANTE');
});

test('busca directamente una barbería mediante su código público', () => {
  render(<App />);

  fireEvent.change(screen.getByLabelText('Ingresa el código de la barbería o del barbero independiente'), {
    target: { value: 't2' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));

  expect(screen.getByText('Barbería Mijares')).toBeInTheDocument();
  expect(screen.getByText('t2')).toBeInTheDocument();
});

test('carga automáticamente la sede indicada por ?sede sin buscar el código manualmente', () => {
  window.history.replaceState({}, '', '/?sede=t2');
  render(<App />);

  expect(screen.getByLabelText('Ingresa el código de la barbería o del barbero independiente')).toHaveValue('t2');
  expect(screen.getByText('Barbería Mijares')).toBeInTheDocument();
});

test('carga automáticamente el perfil independiente indicado por ?codigo', () => {
  window.history.replaceState({}, '', '/?codigo=indep_tenant');
  render(<App />);

  expect(screen.getByLabelText('Ingresa el código de la barbería o del barbero independiente')).toHaveValue('indep_tenant');
  expect(screen.getAllByText(/Barbería Independiente \(Solista\)/).length).toBeGreaterThan(0);
});

test('pausar la agenda de una sede no afecta a las demás', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 't1',
      nombreBarberia: 'Sede Uno',
      estadoLicencia: 'Activa',
      diasRestantes: 30,
      usernameAdmin: 'admin',
      passwordAdmin: 'admin123',
      modules: { scheduleSettings: 'active' }
    },
    {
      id: 't2',
      nombreBarberia: 'Sede Dos',
      estadoLicencia: 'Activa',
      diasRestantes: 30,
      usernameAdmin: 'mijares',
      passwordAdmin: 'mijares2026',
      modules: { scheduleSettings: 'hidden' }
    }
  ]));

  render(<App />);
  iniciarSesion('admin', 'admin123');
  fireEvent.click(screen.getByRole('button', { name: 'Ajustes & Tiempos' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pausar Sede' }));
  fireEvent.click(screen.getByRole('button', { name: /Salir/ }));

  fireEvent.change(screen.getByLabelText('Ingresa el código de la barbería o del barbero independiente'), {
    target: { value: 't2' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  expect(screen.queryByText('Agenda Temporalmente Suspendida')).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Ingresa el código de la barbería o del barbero independiente'), {
    target: { value: 't1' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  expect(screen.getByText('Agenda Temporalmente Suspendida')).toBeInTheDocument();
});

test('guarda y recupera cambios del catálogo al volver a iniciar sesión', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 'shop-1',
    nombreBarberia: 'Gol Cut Barber - Sede Principal',
    estadoLicencia: 'Activa',
    diasRestantes: 30,
    usernameAdmin: 'admin',
    passwordAdmin: 'admin123',
    modules: { servicePricing: 'active' }
  }]));
  const firstRender = render(<App />);
  iniciarSesion('admin', 'admin123');
  fireEvent.click(screen.getByRole('button', { name: 'Servicios & Precios' }));
  fireEvent.change(screen.getByPlaceholderText('Nombre nuevo corte / servicio...'), { target: { value: 'Corte Persistente' } });
  fireEvent.change(screen.getByPlaceholderText('Precio ($)'), { target: { value: '40000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Crear Servicio' }));

  expect(JSON.parse(localStorage.getItem('gol_cut_services'))).toEqual(
    expect.arrayContaining([expect.objectContaining({ nombre: 'Corte Persistente', precio: 40000 })])
  );
  firstRender.unmount();

  render(<App />);
  iniciarSesion('admin', 'admin123');
  fireEvent.click(screen.getByRole('button', { name: 'Servicios & Precios' }));
  expect(screen.getByText('Corte Persistente')).toBeInTheDocument();
});

test('el administrador puede activar su perfil de barbero y sumar un servicio a su producción', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 't1',
    nombreBarberia: 'Sede Principal',
    estadoLicencia: 'Activa',
    diasRestantes: 30,
    quick_turn_enabled: true,
    usernameAdmin: 'admin',
    passwordAdmin: 'admin123'
  }]));
  render(<App />);
  iniciarSesion('admin', 'admin123');

  fireEvent.click(screen.getByRole('checkbox', {
    name: 'También atiendo clientes (aparecer como barbero)'
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Mis Motiladas' }));
  fireEvent.click(screen.getByRole('button', { name: '＋ Turno rápido / sin celular' }));

  fireEvent.change(screen.getByLabelText('Servicio realizado por el administrador'), {
    target: { value: 'Corte del administrador' }
  });
  fireEvent.change(screen.getByLabelText('Precio del servicio del administrador'), {
    target: { value: '50000' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Registrar atención' }));

  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Registrar atención' })).toBeEnabled();
  });
  expect(screen.getByText(/Corte del administrador ·/)).toBeInTheDocument();
  expect(screen.getByRole('main').textContent).toContain('Hoy: 1 atenciones · $50.000');
});

test('el desarrollador puede abrir la sede específica seleccionada para repararla', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 't1',
      nombreBarberia: 'Sede Uno',
      estadoLicencia: 'Activa',
      diasRestantes: 30,
      usernameAdmin: 'admin',
      passwordAdmin: 'admin123',
      modules: { scheduleSettings: 'hidden' }
    },
    {
      id: 't2',
      nombreBarberia: 'Sede Dos',
      estadoLicencia: 'Activa',
      diasRestantes: 30,
      usernameAdmin: 'mijares',
      passwordAdmin: 'mijares2026',
      modules: { scheduleSettings: 'active' }
    }
  ]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  const globalAccountsPanel = screen.getByText('Control Global de Cuentas y Barberos').closest('details');
  expect(globalAccountsPanel).not.toHaveAttribute('open');
  fireEvent.click(screen.getByRole('button', { name: 'Abrir Modo Espejo' }));
  expect(globalAccountsPanel).toHaveAttribute('open');

  fireEvent.click(screen.getAllByRole('button', { name: 'Entrar' })[1]);
  expect(screen.getByRole('button', { name: 'Volver a Desarrollador' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(/Inspección auditada: Sede Dos/);
  expect(screen.getByRole('status', { name: 'Modo Espejo activo' })).toHaveTextContent(/datos conectados; no es un entorno aislado/i);
  expect(JSON.parse(sessionStorage.getItem('gol_cut_developer_inspection_session'))).toMatchObject({
    originalUser: { role: 'superadmin' },
    originalRole: 'superadmin',
    targetKind: 'tenant',
    targetId: 't2'
  });
  fireEvent.click(screen.getByRole('button', { name: 'Volver a Desarrollador' }));

  expect(screen.getByRole('heading', { name: /Consola Desarrollador/ })).toBeInTheDocument();
  expect(sessionStorage.getItem('gol_cut_developer_inspection_session')).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Entrar' })[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Ajustes & Tiempos' }));

  expect(screen.getByRole('heading', { name: 'Credenciales de Administrador (Sede Dos)' })).toBeInTheDocument();
});

test('renovar desde SuperAdmin conserva estado y guarda turno rápido por sede e independiente', async () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 'shop-1',
      nombreBarberia: 'Sede Central',
      estadoLicencia: 'Activa',
      diasRestantes: 30,
      quick_turn_enabled: false,
      modules: { quickTurn: 'locked', barberIncentives: 'hidden' }
    },
    {
      id: 'independent-1',
      nombreBarberia: 'Perfil Solista',
      entityType: 'independent',
      estadoLicencia: 'Activa',
      isIndefinite: true,
      quick_turn_enabled: false,
      modules: { quickTurn: 'hidden', shareBookingLink: 'locked' }
    }
  ]));
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-1',
    sedeId: 'independent-1',
    nombreBarberia: 'Perfil Solista',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    quick_turn_enabled: false,
    modules: { quickTurn: 'hidden', shareBookingLink: 'locked' }
  }]));

  const firstRender = render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  const shopRow = screen.getAllByRole('row', { name: /Sede Central/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  fireEvent.change(screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Sede Central'
  }), { target: { value: 'active' } });
  fireEvent.click(within(shopRow).getByRole('button', { name: 'Aplicar / renovar' }));
  await waitFor(() => expect(JSON.parse(localStorage.getItem('gol_cut_tenants'))
    .find(tenant => tenant.id === 'shop-1')).toEqual(expect.objectContaining({
    estadoLicencia: 'Activa',
    quick_turn_enabled: true,
    app_settings: expect.objectContaining({
      saasMembership: expect.objectContaining({
        maxBarbers: 4,
        priceCop: 0,
        uiMode: 'full',
        modules: expect.objectContaining({ quickTurn: 'active', barberIncentives: 'hidden' })
      })
    })
  })));
  const renewedShop = JSON.parse(localStorage.getItem('gol_cut_tenants'))
    .find(tenant => tenant.id === 'shop-1');
  const shopRemainingMs = new Date(renewedShop.expiresAt).getTime() - Date.now();
  expect(shopRemainingMs).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  expect(shopRemainingMs).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000);

  const independentRow = screen.getAllByRole('row', { name: /Perfil Solista/ })
    .find(row => within(row).queryByRole('button', { name: 'Aplicar / renovar' }));
  fireEvent.change(screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Perfil Solista'
  }), { target: { value: 'active' } });
  fireEvent.click(within(independentRow).getByRole('button', { name: 'Aplicar / renovar' }));
  await waitFor(() => expect(JSON.parse(localStorage.getItem('gol_cut_perfiles_independientes'))[0])
    .toEqual(expect.objectContaining({
      estadoLicencia: 'Activa',
      quick_turn_enabled: true,
      modules: expect.objectContaining({ quickTurn: 'active', shareBookingLink: 'locked' })
    })));

  firstRender.unmount();
  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  expect(screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Sede Central'
  })).toHaveValue('active');
  expect(screen.getByRole('combobox', {
    name: 'Estado de Turno rápido / cobro sin cita para Perfil Solista'
  })).toHaveValue('active');
});

test('el desarrollador entra al panel del barbero vinculado y ve solo sus citas e insumos', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    { id: 't1', nombreBarberia: 'Sede Uno', estadoLicencia: 'Activa', isIndefinite: true },
    { id: 't2', nombreBarberia: 'Sede Dos', estadoLicencia: 'Activa', isIndefinite: true }
  ]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([
    {
      id: 'barber-other',
      nombre: 'Otro Barbero',
      sedeId: 't1',
      isIndefinite: true,
      barberSelfManagement: { enabled: true, paused: true, remainingMs: 1000 },
      barberSupplies: [{ id: 'supply-other', name: 'Insumo de otro perfil', price: 5000 }]
    },
    {
      id: 'barber-target',
      nombre: 'Barbero Específico',
      sedeId: 't2',
      isIndefinite: true,
      barberSelfManagement: { enabled: true, paused: true, remainingMs: 1000 },
      barberSupplies: [{ id: 'supply-target', name: 'Insumo del barbero elegido', price: 8000 }]
    }
  ]));
  localStorage.setItem('gol_cut_profile_overrides_v1', JSON.stringify({
    'barber-target': { barber_self_management_data: { introSeen: true, paysChair: 'no' } }
  }));
  localStorage.setItem('gol_cut_citas_mes', JSON.stringify([
    { id: 'appointment-other', bookingEntityId: 'barber-other', cliente: 'Cliente de otro barbero', estado: 'pendiente' },
    { id: 'appointment-target', bookingEntityId: 'barber-target', cliente: 'Cliente del barbero elegido', estado: 'pendiente' }
  ]));
  localStorage.setItem('gol_cut_last_reset', String(Date.now()));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  const barberRow = screen.getByRole('row', { name: /Barbero Específico/ });
  fireEvent.click(within(barberRow).getByRole('button', { name: 'Entrar' }));

  expect(screen.getByRole('heading', { name: 'Panel Barbero - Barbero Específico' })).toBeInTheDocument();
  expect(screen.getByText(/Sede: Sede Dos/)).toBeInTheDocument();
  expect(screen.getByText('Cliente del barbero elegido')).toBeInTheDocument();
  expect(screen.queryByText('Cliente de otro barbero')).not.toBeInTheDocument();
  expect(screen.getByText(/Insumo del barbero elegido/)).toBeInTheDocument();
  expect(screen.queryByText(/Insumo de otro perfil/)).not.toBeInTheDocument();
  expect(JSON.parse(sessionStorage.getItem('gol_cut_developer_inspection_session'))).toMatchObject({
    originalUser: { role: 'superadmin' },
    targetKind: 'barber',
    targetId: 'barber-target'
  });

  fireEvent.click(screen.getByRole('button', { name: 'Volver a Desarrollador' }));
  expect(screen.getByRole('heading', { name: /Consola Desarrollador/ })).toBeInTheDocument();
});

test('el desarrollador puede volver directamente desde la cuenta independiente inspeccionada', () => {
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-target',
    nombreBarberia: 'Perfil Independiente Específico',
    propietario: 'Barbero Independiente',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    serviciosPropios: []
  }]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');
  const independentRow = screen.getAllByRole('row', { name: /Perfil Independiente Específico/ })
    .find(row => within(row).queryByRole('button', { name: 'Entrar' }));
  fireEvent.click(within(independentRow).getByRole('button', { name: 'Entrar' }));

  expect(screen.getByRole('button', { name: 'Volver a Desarrollador' })).toBeInTheDocument();
  expect(JSON.parse(sessionStorage.getItem('gol_cut_developer_inspection_session'))).toMatchObject({
    originalUser: { role: 'superadmin' },
    targetKind: 'independent',
    targetId: 'independent-target'
  });
  fireEvent.click(screen.getByRole('button', { name: 'Volver a Desarrollador' }));
  expect(screen.getByRole('heading', { name: /Consola Desarrollador/ })).toBeInTheDocument();
});

test('bloquea el panel de una sede pausada y conserva solo la activación por WhatsApp', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 't2',
      nombreBarberia: 'Barbería Mijares',
      estadoLicencia: 'Pausada (Vencida)',
      diasRestantes: 0,
      usernameAdmin: 'mijares',
      passwordAdmin: 'mijares2026'
    }
  ]));

  render(<App />);
  iniciarSesion('mijares', 'mijares2026');

  expect(screen.getByRole('link', { name: /Solicitar activación por WhatsApp/ })).toBeInTheDocument();
  expect(screen.queryByText(/Control de Pausa \/ Bloqueo General Sede/)).not.toBeInTheDocument();
});

test('bloquea también las cuentas de barberos independientes pausadas', () => {
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([
    {
      id: 'indep-1',
      nombreBarberia: 'Barbería Independiente',
      propietario: 'Barbero Independiente',
      username: 'independiente',
      clave: 'clave123',
      estadoLicencia: 'Pausada (Vencida)',
      diasRestantes: 0
    }
  ]));

  render(<App />);
  iniciarSesion('independiente', 'clave123');

  expect(screen.getByRole('link', { name: /Solicitar activación por WhatsApp/ })).toBeInTheDocument();
});

test('impide el inicio de sesión local de un barbero bloqueado', () => {
  localStorage.setItem('gol_cut_barberos', JSON.stringify([
    {
      id: 'barber-1',
      username: 'elkin',
      nombre: 'Elkin Ramírez',
      claveAcceso: 'barbero123',
      estado: 'Activo',
      accessBlocked: true,
      sedeId: 't1'
    }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.getByText('La cuenta está bloqueada. Solo el administrador puede volver a activarla.')).toBeInTheDocument();
  expect(screen.queryByText('Panel Barbero - Elkin Ramírez')).not.toBeInTheDocument();
});

test('el estado explícito desbloqueado prevalece sobre un indicador de bloqueo antiguo', () => {
  localStorage.setItem('gol_cut_barberos', JSON.stringify([
    {
      id: 'barber-1',
      username: 'elkin',
      nombre: 'Elkin Ramírez',
      claveAcceso: 'barbero123',
      estado: 'Activo',
      accessBlocked: false,
      isLocked: true,
      billingCycleDays: 30,
      billingCycleStartedAt: new Date().toISOString(),
      sedeId: 't1'
    }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.getByText('Panel Barbero - Elkin Ramírez')).toBeInTheDocument();
  expect(screen.queryByText('La cuenta está bloqueada. Solo el administrador puede volver a activarla.')).not.toBeInTheDocument();
});

test('el panel del barbero normal no muestra la foto de perfil ni controles para modificarla', () => {
  const profilePhoto = 'data:image/jpeg;base64,cGhvdG8=';
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 't1',
    nombreBarberia: 'Sede Central',
    estadoLicencia: 'Activa',
    isIndefinite: true
  }]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([{
    id: 'barber-1',
    username: 'elkin',
    nombre: 'Elkin Ramírez',
    claveAcceso: 'barbero123',
    estado: 'Activo',
    accessBlocked: false,
    isIndefinite: true,
    sedeId: 't1',
    profilePhoto
  }]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.queryByRole('img', { name: /Foto de perfil/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Cargar foto de perfil/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Quitar foto' })).not.toBeInTheDocument();
  expect(screen.queryByText('Solo el administrador puede modificar la foto de perfil.')).not.toBeInTheDocument();
});

test('una sede con cero días restantes queda bloqueada y muestra aviso de vencimiento', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 't1',
      nombreBarberia: 'Sede Activa',
      estadoLicencia: 'Activa',
      diasRestantes: 0,
      bloqueadoDesarrollador: false
    }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.getByText('Suscripción vencida')).toBeInTheDocument();
  expect(screen.queryByText('Panel Barbero - Elkin Ramírez')).not.toBeInTheDocument();
});

test('el vencimiento de barbero bloquea su acceso aunque la sede siga activa', () => {
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    {
      id: 't1',
      nombreBarberia: 'Sede Activa',
      estadoLicencia: 'Activa',
      diasRestantes: 23,
      bloqueadoDesarrollador: false
    }
  ]));
  localStorage.setItem('gol_cut_barberos', JSON.stringify([
    {
      id: 'barber-1',
      username: 'elkin',
      nombre: 'Elkin Ramírez',
      claveAcceso: 'barbero123',
      estado: 'Activo',
      accessBlocked: false,
      isLocked: true,
      billingCycleDays: 30,
      billingCycleStartedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      sedeId: 't1'
    }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.getByText(/La suscripción de esta cuenta venció/i)).toBeInTheDocument();
  expect(screen.queryByText('Panel Barbero - Elkin Ramírez')).not.toBeInTheDocument();
});

test('el consolidado del barbero incluye solo citas completadas de hoy', () => {
  const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const ayer = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  localStorage.setItem('gol_cut_last_reset', String(Date.now()));
  localStorage.setItem('gol_cut_citas_mes', JSON.stringify([
    { id: 'hoy-1', barbero: 'Elkin Ramírez', fecha: hoy, precio: 42000, estado: 'completada' },
    { id: 'hoy-confirmada', barbero: 'Elkin Ramírez', fecha: hoy, precio: 10000, estado: 'confirmada' },
    { id: 'ayer-1', barbero: 'Elkin Ramírez', fecha: ayer, precio: 80000, estado: 'completada' },
    { id: 'hoy-2', barbero: 'Elkin Ramírez', fecha: hoy, precio: 15000, estado: 'cancelada' }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  const consolidado = screen.getByLabelText('Ingresos propios del día y mes');
  expect(consolidado.textContent).toContain((42000).toLocaleString());
  expect(consolidado.textContent).not.toContain((52000).toLocaleString());
  expect(consolidado.textContent).not.toContain((132000).toLocaleString());
  expect(consolidado.textContent).not.toContain((67000).toLocaleString());
});

test('confirmar una cita de hoy actualiza el consolidado y conserva el estado', async () => {
  const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  localStorage.setItem('gol_cut_last_reset', String(Date.now()));
  localStorage.setItem('gol_cut_citas_mes', JSON.stringify([
    { id: 'cita-pendiente', barbero: 'Elkin Ramírez', fecha: hoy, precio: 32000, estado: 'confirmada' }
  ]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');
  expect(screen.getByLabelText('Ingresos propios del día y mes').textContent).not.toContain((32000).toLocaleString());
  fireEvent.click(screen.getByRole('button', { name: 'Atendido' }));

  await waitFor(() => {
    expect(screen.getByLabelText('Ingresos propios del día y mes').textContent).toContain((32000).toLocaleString());
    expect(JSON.parse(localStorage.getItem('gol_cut_citas_mes'))[0].estado).toBe('completada');
  });
});

test('el cobro presencial del barbero se suma al consolidado diario', async () => {
  localStorage.setItem('gol_cut_last_reset', String(Date.now()));
  localStorage.setItem('gol_cut_citas_mes', JSON.stringify([]));
  localStorage.setItem('gol_cut_tenants', JSON.stringify([{
    id: 't1',
    nombreBarberia: 'Sede Principal',
    estadoLicencia: 'Activa',
    diasRestantes: 30,
    quick_turn_enabled: true
  }]));

  render(<App />);
  iniciarSesion('elkin', 'barbero123');
  fireEvent.click(screen.getByRole('button', { name: '＋ Turno rápido / sin celular' }));
  fireEvent.click(screen.getByRole('button', { name: 'Registrar Cobro' }));

  await waitFor(() => {
    expect(screen.getByLabelText('Ingresos propios del día y mes').textContent).toContain((25000).toLocaleString());
    expect(JSON.parse(localStorage.getItem('gol_cut_citas_mes'))[0]).toEqual(expect.objectContaining({
      estado: 'completada',
      fecha: expect.any(String),
      precio: 25000
    }));
  });
});

test('el turno rápido del barbero vinculado queda oculto si su sede lo tiene deshabilitado', () => {
  render(<App />);
  iniciarSesion('elkin', 'barbero123');

  expect(screen.queryByRole('button', { name: '＋ Turno rápido / sin celular' })).not.toBeInTheDocument();
});

test('el consolidado independiente suma citas completadas y cobros walk-in de hoy', async () => {
  const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const ayer = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  localStorage.setItem('gol_cut_last_reset', String(Date.now()));
  localStorage.setItem('gol_cut_citas_mes', JSON.stringify([
    { id: 'indep-hoy', bookingEntityId: 'indep_tenant', fecha: hoy, precio: 31000, estado: 'completada' },
    { id: 'indep-ayer', bookingEntityId: 'indep_tenant', fecha: ayer, precio: 90000, estado: 'completada' }
  ]));
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    { id: 't1', nombreBarberia: 'Sede Principal', estadoLicencia: 'Activa', diasRestantes: 30 },
    { id: 'indep_tenant', nombreBarberia: 'Barbería Independiente', estadoLicencia: 'Activa', diasRestantes: 30, entityType: 'independent', quick_turn_enabled: true, modules: { incomeConsolidation: 'active', quickTurn: 'active' } }
  ]));

  render(<App />);
  iniciarSesion('independiente', 'solo2026');
  expect(screen.getByText('💰 Consolidado Ganancias Hoy').parentElement.textContent).toContain((31000).toLocaleString());
  fireEvent.click(screen.getByRole('button', { name: '＋ Turno rápido / sin celular' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sumar a mi Caja' }));

  await waitFor(() => {
    expect(screen.getByText('💰 Consolidado Ganancias Hoy').parentElement.textContent).toContain((61000).toLocaleString());
  });
});

test('muestra aviso de módulos con candado, oculta módulos ocultos y conserva el resto del perfil', () => {
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-1',
    sedeId: 'independent-1',
    nombreBarberia: 'Perfil Solista',
    propietario: 'Barbero Uno',
    username: 'independiente',
    clave: 'solo2026',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    serviciosPropios: [{ id: 'service-1', nombre: 'Corte', precio: 30000 }],
    modules: {
      incomeConsolidation: 'locked',
      viewIncome: 'hidden',
      shareBookingLink: 'hidden'
    }
  }]));

  render(<App />);
  iniciarSesion('independiente', 'solo2026');

  expect(screen.getByRole('status', { name: 'Consolidar ganancias con candado' }))
    .toHaveTextContent('Sube de plan');
  expect(screen.queryByText('💰 Consolidado Ganancias Hoy')).not.toBeInTheDocument();
  expect(screen.queryByText('Comparte tu agenda de reservas')).not.toBeInTheDocument();
  expect(screen.getByText(/Citas Agendadas por Clientes \(En Tiempo Real\)/)).toBeInTheDocument();
});

test('respeta activo, candado y oculto en los nuevos espacios del perfil independiente', () => {
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'independent-modules',
    sedeId: 'independent-modules',
    nombreBarberia: 'Perfil Modular',
    propietario: 'Barbero Modular',
    username: 'independiente',
    clave: 'solo2026',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    serviciosPropios: [],
    modules: {
      clientPortfolio: 'active',
      savingsGoals: 'locked',
      shareBookingLink: 'hidden'
    }
  }]));

  render(<App />);
  iniciarSesion('independiente', 'solo2026');

  expect(screen.getByRole('heading', { name: 'Cartera y notas de cliente' })).toBeInTheDocument();
  expect(screen.getByLabelText('Nombre del cliente de la cartera')).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Metas y bolsillos de ahorro con candado' }))
    .toHaveTextContent('Sube al plan Superior');
  expect(screen.queryByLabelText('Nombre de la meta de ahorro')).not.toBeInTheDocument();
  expect(screen.queryByText('Comparte tu agenda de reservas')).not.toBeInTheDocument();
});

test('el independiente ve el espacio de autogestión cuando el desarrollador lo habilita', () => {
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([{
    id: 'indep-1',
    nombreBarberia: 'Perfil Solista',
    propietario: 'Barbero Uno',
    username: 'independiente',
    clave: 'solo2026',
    estadoLicencia: 'Activa',
    isIndefinite: true,
    serviciosPropios: [{ id: 'service-1', nombre: 'Corte', precio: 30000 }],
    profilePhoto: 'data:image/jpeg;base64,cGhvdG8=',
    barberSelfManagement: {
      enabled: true,
      hidden: false,
      blocked: false,
      paused: false,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }
  }]));

  render(<App />);
  iniciarSesion('independiente', 'solo2026');

  expect(screen.getByRole('region', { name: 'Espacio de autogestión' })).toBeInTheDocument();
  expect(screen.getByText(/Este espacio fue habilitado por el desarrollador/)).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Espacio de insumos' })).not.toBeInTheDocument();
  expect(screen.queryByRole('img', { name: /Foto de perfil/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Cargar foto de perfil/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Quitar foto' })).not.toBeInTheDocument();
  expect(screen.queryByText('Solo el administrador puede modificar la foto de perfil.')).not.toBeInTheDocument();
});

test('los perfiles con administrador e independiente pueden cargar y conservar su logo', async () => {
  const { unmount } = render(<App />);
  iniciarSesion('admin', 'admin123');
  expect(screen.queryByRole('img', { name: /Foto de perfil/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Cargar foto de perfil/)).not.toBeInTheDocument();
  expect(screen.queryByText(/La imagen se optimiza automáticamente/)).not.toBeInTheDocument();
  const logoSede = screen.getByLabelText('Cargar logo de Gol Cut Barber - Sede Principal');
  const archivoLogo = new File(['logo-demo'], 'logo.png', { type: 'image/png' });
  fireEvent.change(logoSede, { target: { files: [archivoLogo] } });
  await waitFor(() => {
    const sedes = JSON.parse(localStorage.getItem('gol_cut_tenants'));
    expect(sedes.find(tenant => tenant.id === 't1').logo).toMatch(/^data:image\/png;base64,/);
  });
  unmount();

  const sedeReload = render(<App />);
  iniciarSesion('admin', 'admin123');
  expect(screen.getByAltText('Logo de Gol Cut Barber - Sede Principal')).toBeInTheDocument();
  sedeReload.unmount();

  const perfilRender = render(<App />);
  iniciarSesion('independiente', 'solo2026');
  expect(screen.queryByRole('img', { name: /Foto de perfil/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Cargar foto de perfil/)).not.toBeInTheDocument();
  const logoIndependiente = screen.getByLabelText('Cargar logo de Barbería Independiente (Solista)');
  fireEvent.change(logoIndependiente, { target: { files: [archivoLogo] } });
  await waitFor(() => {
    const perfiles = JSON.parse(localStorage.getItem('gol_cut_perfiles_independientes'));
    expect(perfiles[0].logo).toMatch(/^data:image\/png;base64,/);
  });
  perfilRender.unmount();

  render(<App />);
  iniciarSesion('independiente', 'solo2026');
  expect(screen.getByAltText('Logo de Barbería Independiente (Solista)')).toBeInTheDocument();
});

test('el desarrollador puede revisar, reemplazar y quitar logos de sedes y perfiles independientes', async () => {
  const logoInicial = 'data:image/png;base64,aGVsbG8=';
  localStorage.setItem('gol_cut_tenants', JSON.stringify([
    { id: 'shop-1', codigoPublico: 'shop-1', nombreBarberia: 'Barbería Uno', estadoLicencia: 'Activa', diasRestantes: 30, logo: logoInicial },
    { id: 'shop-2', codigoPublico: 'shop-2', nombreBarberia: 'Barbería Dos', estadoLicencia: 'Activa', diasRestantes: 30, logo: logoInicial }
  ]));
  localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify([
    { id: 'indep-1', nombreBarberia: 'Perfil Solista', propietario: 'Barbero Uno', estadoLicencia: 'Activa', diasRestantes: 30, logo: logoInicial, serviciosPropios: [] }
  ]));

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  expect(screen.getByAltText('Logo de Barbería Uno')).toBeInTheDocument();
  expect(screen.getByAltText('Logo de Barbería Dos')).toBeInTheDocument();
  expect(screen.getByAltText('Logo de Perfil Solista')).toBeInTheDocument();

  const archivoLogo = new File(['nuevo-logo'], 'logo.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Cargar logo de Barbería Uno'), { target: { files: [archivoLogo] } });
  await waitFor(() => {
    const sedes = JSON.parse(localStorage.getItem('gol_cut_tenants'));
    expect(sedes.find(tenant => tenant.id === 'shop-1').logo).not.toBe(logoInicial);
  });

  fireEvent.click(screen.getAllByRole('button', { name: 'Quitar logo' })[0]);
  await waitFor(() => {
    const sedes = JSON.parse(localStorage.getItem('gol_cut_tenants'));
    expect(sedes.find(tenant => tenant.id === 'shop-1').logo).toBe('');
    expect(sedes.find(tenant => tenant.id === 'shop-2').logo).toBe(logoInicial);
  });
});

test('el administrador ve y puede copiar el código de búsqueda de su sede', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  });

  render(<App />);
  iniciarSesion('admin', 'admin123');

  expect(screen.getByText('t1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copiar código de búsqueda t1' }));

  await waitFor(() => expect(writeText).toHaveBeenCalledWith('t1'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Código copiado.'));

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copiar link directo t1' }));
    await Promise.resolve();
  });
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(
    `${window.location.origin}${window.location.pathname}?sede=t1`
  ));
  await waitFor(() => expect(screen.getByText('Link copiado')).toBeInTheDocument());
});

test('el desarrollador puede copiar enlaces directos de sedes y perfiles independientes', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  });

  render(<App />);
  iniciarSesion('elkin-dev26', 'elkin2026');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copiar link directo t1' }));
    await Promise.resolve();
  });
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(
    `${window.location.origin}${window.location.pathname}?sede=t1`
  ));

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copiar link directo indep_tenant' }));
    await Promise.resolve();
  });
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(
    `${window.location.origin}${window.location.pathname}?sede=indep_tenant`
  ));
});

test('el perfil independiente ve y puede copiar su código de búsqueda', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  });

  render(<App />);
  iniciarSesion('independiente', 'solo2026');

  expect(screen.getByText('indep_tenant')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copiar código de búsqueda indep_tenant' }));

  await waitFor(() => expect(writeText).toHaveBeenCalledWith('indep_tenant'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Código copiado.'));
});
