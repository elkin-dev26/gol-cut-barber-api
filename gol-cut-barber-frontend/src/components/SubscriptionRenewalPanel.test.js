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
        payment_account_holder: 'Titular Demo'
      }}
      onRedeem={onRedeem}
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
      developerConfig={{ dev_safe_mode_triggered: true }}
      onRedeem={onRedeem}
    />
  );

  expect(screen.getByRole('alert')).toHaveTextContent(/modo seguro está activo/i);
  expect(screen.getByLabelText('PIN de activación de suscripción')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Canjear PIN' })).toBeDisabled();
  expect(onRedeem).not.toHaveBeenCalled();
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
