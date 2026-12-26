import './apiKeys.scss';

const STORAGE_KEY = 'bebra-api-keys';
const API_HASH_LENGTH = 32;

type ApiKeys = { apiId: number; apiHash: string };

export function getApiKeys(): ApiKeys {
  return JSON.parse(localStorage.getItem(STORAGE_KEY)!);
}

export function askApiKeysAgain() {
  localStorage.removeItem(STORAGE_KEY);
  window.location.reload();
}

// The page is public, so it ships without keys: everyone enters their own once, and they stay on the device
export function requestApiKeys() {
  if (localStorage.getItem(STORAGE_KEY)) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const form = document.createElement('form');
    form.className = 'bebra-keys';
    form.innerHTML = `
      <img src="./icon-192x192.png" alt="" width="96" height="96">
      <h1>BebraGram</h1>
      <p>Введи свои ключи Telegram. Они нужны один раз и останутся только на этом устройстве.</p>
      <input name="id" inputmode="numeric" autocomplete="off" placeholder="api_id" aria-label="api_id">
      <input name="hash" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="api_hash"
        aria-label="api_hash">
      <p class="bebra-keys-error" role="alert"></p>
      <button type="submit">Продолжить</button>
      <a href="https://my.telegram.org/apps" target="_blank" rel="noopener noreferrer">Где взять ключи</a>
    `;
    document.body.appendChild(form);
    document.documentElement.classList.remove('initial');

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const apiId = Number(String(data.get('id')).trim());
      const apiHash = String(data.get('hash')).trim().toLowerCase();
      if (!Number.isInteger(apiId) || apiId <= 0 || !/^[0-9a-f]+$/.test(apiHash)
        || apiHash.length !== API_HASH_LENGTH) {
        form.querySelector('.bebra-keys-error')!.textContent
          = 'Проверь ключи: api_id это число, api_hash это 32 цифры и буквы.';
        return;
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify({ apiId, apiHash } satisfies ApiKeys));
      form.remove();
      resolve();
    });
  });
}
