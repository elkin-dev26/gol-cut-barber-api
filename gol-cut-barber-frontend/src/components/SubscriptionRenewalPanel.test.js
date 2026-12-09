import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SubscriptionRenewalPanel from './SubscriptionRenewalPanel';

test('shows payment details, copies them and displays the PIN duration returned by Supabase', async () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  });
  const onRedeem = jest.fn().mockResolvedValue({
    days: 60,
    subscriptionExpiresAt: '2027-01-30T00:00:00.000Z'
  });
  render(
    <SubscriptionRenewalPanel
      targetId="shop-1"
      targetKind="tenant"
      developerConfig={{
        payment_method_label: 'Nequi',
        payment_account_number: '3001234567',
        payment_breb_key: 'correo@bre-b',
        payment_account_holder: 'Titular Demo',
        grace_days: 3
      }}
      onRedeem={onRedeem}
      visible
      subscriptionExpiresAt="2026-12-03T12:00:00.000Z"
      currentTime="2026-12-01T12:00:00.000Z"
    />
  );

  expect(screen.getByText('3001234567')).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Copiar' })[0]);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('correo@bre-b'));

  fireEvent.change(screen.getByLabelText('PIN de activación de suscripción'), {
    target: { value: 'GCB-TEST' }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Canjear PIN' }));
  await waitFor(() => expect(onRedeem).toHaveBeenCalledWith('GCB-TEST', {
    targetId: 'shop-1',
    targetKind: 'tenant'
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('PIN aplicado: 60 días.');
});

test('blocks redemption and shows an institutional notice in developer safe mode', () => {
  const onRedeem = jest.fn();
  render(
    <SubscriptionRenewalPanel
      targetId="entity-1"
      targetKind="booking_entity"
      developerConfig={{ dev_safe_mode_triggered: true, grace_days: 7 }}
      onRedeem={onRedeem}
      visible
      subscriptionExpiresAt="2026-11-26T12:00:00.000Z"
      currentTime="2026-12-01T12:00:00.000Z"
    />
  );

  expect(screen.getByRole('alert')).toHaveTextContent(/modo seguro está activo/i);
  expect(screen.getByLabelText('PIN de activación de suscripción')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Canjear PIN' })).toBeDisabled();
  expect(onRedeem).not.toHaveBeenCalled();
});

test('asks for confirmation before opening early-renewal details', () => {
  const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(
    <SubscriptionRenewalPanel
      targetId="shop-2"
      targetKind="tenant"
      developerConfig={{ payment_account_number: '3005556677' }}
      onRedeem={jest.fn()}
      visible
      subscriptionExpiresAt="2027-01-30T12:00:00.000Z"
      currentTime="2026-12-01T12:00:00.000Z"
    />
  );

  expect(screen.queryByText('3005556677')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Renovar por adelantado' }));

  expect(confirmSpy).toHaveBeenCalled();
  expect(screen.getByText('3005556677')).toBeInTheDocument();
  expect(screen.getByLabelText('PIN de activación de suscripción')).toBeInTheDocument();
  confirmSpy.mockRestore();
});

test('does not render when the current role is not permitted to renew', () => {
  render(
    <SubscriptionRenewalPanel
      targetId="barber-1"
      targetKind="booking_entity"
      developerConfig={{}}
      onRedeem={jest.fn()}
      visible={false}
    />
  );

  expect(screen.queryByRole('region', { name: 'Renovar o activar suscripción' })).not.toBeInTheDocument();
});

test('does not render payment details when role visibility is not explicitly granted', () => {
  render(
    <SubscriptionRenewalPanel
      targetId="barber-2"
      targetKind="booking_entity"
      developerConfig={{ payment_account_number: '3001112233' }}
      onRedeem={jest.fn()}
    />
  );

  expect(screen.queryByText('3001112233')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Renovar o activar suscripción' })).not.toBeInTheDocument();
});
