import { createManagedHostRecognition, managedHostOrigin } from './managed-host-recognition.mjs';

/** Mount the standalone operator sign-in and then attach the selected host controls. */
export async function mountManagedHostLaunch(root, { provider, mountHost, browser = window }) {
  const recognition = createManagedHostRecognition(provider, { browser });
  const document = root.ownerDocument;
  const heading = document.createElement('h1');
  heading.textContent = 'Manage room access';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const button = document.createElement('button');
  button.textContent = 'Recognise me as the room host';
  const callback = browser.location.pathname === '/connect/return' && Boolean(browser.location.search);
  status.textContent = callback ? 'Verifying host recognition…' : 'Host recognition is required.';
  button.disabled = callback;
  root.replaceChildren(heading, status, button);

  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = 'Opening the issuer…';
    if (!await recognition.begin()) {
      button.disabled = false;
      status.textContent = 'Host recognition could not start.';
    }
  });

  if (callback) {
    if (await recognition.complete()) {
      mountHost(root, { hostOrigin: managedHostOrigin, authorize: recognition.authorize });
    } else {
      status.textContent = 'Host recognition could not be verified.';
      button.disabled = false;
    }
  }
  return recognition.close;
}
