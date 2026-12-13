import { act } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import InstallApp from './InstallApp';

test('abre la guía manual cuando el navegador no ofrece beforeinstallprompt', () => {
  render(<InstallApp />);

  fireEvent.click(screen.getByRole('button', { name: 'Instalar / agregar a inicio' }));

  expect(screen.getByText(/Abre esta página en Chrome, Edge o el navegador del teléfono/)).toBeInTheDocument();
  expect(screen.getByText(/menú ⋮ y elige “Instalar aplicación” o “Agregar a pantalla de inicio”/)).toBeInTheDocument();
});

test('indica cómo instalar desde Safari cuando se abrió un enlace de WhatsApp en iPhone', () => {
  const originalUserAgent = navigator.userAgent;
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) WhatsApp'
  });
  render(<InstallApp />);

  fireEvent.click(screen.getByRole('button', { name: 'Instalar / agregar a inicio' }));

  expect(screen.getByText(/Abriste la app desde otra aplicación/)).toBeInTheDocument();
  expect(screen.getByText(/Toca Compartir \(el cuadro con una flecha hacia arriba\)/)).toBeInTheDocument();
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent });
});

test('usa beforeinstallprompt y muestra que la app quedó instalada al aceptar', async () => {
  const prompt = jest.fn().mockResolvedValue(undefined);
  const beforeInstallPrompt = new Event('beforeinstallprompt', { cancelable: true });
  beforeInstallPrompt.prompt = prompt;
  beforeInstallPrompt.userChoice = Promise.resolve({ outcome: 'accepted' });
  render(<InstallApp />);

  act(() => {
    window.dispatchEvent(beforeInstallPrompt);
  });

  fireEvent.click(await screen.findByRole('button', { name: 'Instalar / agregar a inicio' }));

  expect(prompt).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(screen.getByRole('status')).toHaveTextContent('Aplicación instalada');
  });
});
