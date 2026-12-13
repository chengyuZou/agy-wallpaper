import launcherCss from '../styles/launcher.css';

const LAUNCHER_STYLE_ID = 'agy-wallpaper-launcher-style';
const LAUNCHER_BUTTON_ATTR = 'data-agy-wallpaper-launcher';
const MODAL_BACKDROP_ID = 'agy-wallpaper-modal-backdrop';
const MODAL_CLOSE_TRANSITION_MS = 190;

const WALLPAPER_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="4" width="18" height="16" rx="2" />' +
  '<circle cx="9" cy="10" r="1.5" />' +
  '<path d="m21 16-5-5-4 4-2-2-7 7" />' +
  '</svg>';

export interface WallpaperPanelLauncher {
  syncPanelUrl(panelUrl: string): void;
  destroy(): void;
}

function findNativeSettingsButton(): HTMLButtonElement | null {
  const buttons = document.querySelectorAll<HTMLButtonElement>('button');
  for (const button of buttons) {
    if (button.hasAttribute(LAUNCHER_BUTTON_ATTR)) {
      continue;
    }

    if (button.textContent?.trim() === 'Settings') {
      return button;
    }
  }

  return null;
}

// Mounts a native-styled "Wallpapers" button above Antigravity's left-sidebar Settings button
// and opens the local Vue control panel inside a wide in-app modal overlay.
export function createWallpaperPanelLauncher(): WallpaperPanelLauncher {
  let currentPanelUrl = '';
  let styleElement: HTMLStyleElement | null = null;
  let triggerButton: HTMLButtonElement | null = null;
  let modalBackdrop: HTMLDivElement | null = null;
  let modalIframe: HTMLIFrameElement | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let mutationObserver: MutationObserver | null = null;
  let syncFrameId: number | null = null;
  let destroyed = false;

  function ensureStyle(): void {
    const existing = document.getElementById(LAUNCHER_STYLE_ID);
    if (existing instanceof HTMLStyleElement) {
      styleElement = existing;
      if (styleElement.textContent !== launcherCss) {
        styleElement.textContent = launcherCss;
      }
      return;
    }

    styleElement = document.createElement('style');
    styleElement.id = LAUNCHER_STYLE_ID;
    styleElement.textContent = launcherCss;
    (document.head ?? document.documentElement).appendChild(styleElement);
  }

  function removeModalImmediately(): void {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }

    modalBackdrop?.remove();
    modalBackdrop = null;
    modalIframe = null;
    document.getElementById(MODAL_BACKDROP_ID)?.remove();
  }

  function closeModal(): void {
    if (!modalBackdrop) {
      return;
    }

    modalBackdrop.dataset.open = 'false';
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
    }

    const backdropToRemove = modalBackdrop;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (modalBackdrop === backdropToRemove) {
        removeModalImmediately();
      }
    }, MODAL_CLOSE_TRANSITION_MS);
  }

  function openModal(): void {
    if (!currentPanelUrl) {
      return;
    }

    if (modalBackdrop) {
      if (closeTimer !== null) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (modalIframe && modalIframe.src !== currentPanelUrl) {
        modalIframe.src = currentPanelUrl;
      }
      modalBackdrop.dataset.open = 'true';
      return;
    }

    ensureStyle();
    document.getElementById(MODAL_BACKDROP_ID)?.remove();

    const backdrop = document.createElement('div');
    backdrop.id = MODAL_BACKDROP_ID;
    backdrop.dataset.open = 'false';
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
        closeModal();
      }
    });

    const shell = document.createElement('div');
    shell.className = 'agy-wallpaper-modal-shell';

    const header = document.createElement('div');
    header.className = 'agy-wallpaper-modal-header';

    const title = document.createElement('span');
    title.className = 'agy-wallpaper-modal-title';
    title.innerHTML = `${WALLPAPER_ICON_SVG}<span>Wallpapers</span>`;

    const actions = document.createElement('div');
    actions.className = 'agy-wallpaper-modal-actions';

    const openExternalBtn = document.createElement('button');
    openExternalBtn.type = 'button';
    openExternalBtn.className = 'agy-wallpaper-modal-btn';
    openExternalBtn.textContent = 'Open in Browser';
    openExternalBtn.addEventListener('click', () => {
      if (currentPanelUrl) {
        window.open(currentPanelUrl, '_blank', 'noopener');
      }
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'agy-wallpaper-modal-btn agy-wallpaper-modal-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', () => {
      closeModal();
    });

    actions.appendChild(openExternalBtn);
    actions.appendChild(closeBtn);
    header.appendChild(title);
    header.appendChild(actions);

    const iframe = document.createElement('iframe');
    iframe.className = 'agy-wallpaper-modal-frame';
    iframe.title = 'AGY Wallpaper Control Panel';
    iframe.src = currentPanelUrl;

    shell.appendChild(header);
    shell.appendChild(iframe);
    backdrop.appendChild(shell);

    (document.body ?? document.documentElement).appendChild(backdrop);
    modalBackdrop = backdrop;
    modalIframe = iframe;

    requestAnimationFrame(() => {
      if (modalBackdrop === backdrop) {
        backdrop.dataset.open = 'true';
      }
    });
  }

  function toggleModal(): void {
    if (modalBackdrop && modalBackdrop.dataset.open === 'true') {
      closeModal();
      return;
    }

    openModal();
  }

  function ensureSidebarTrigger(): void {
    if (destroyed || !currentPanelUrl) {
      return;
    }

    const settingsBtn = findNativeSettingsButton();
    if (!settingsBtn || !settingsBtn.parentElement) {
      return;
    }

    const parent = settingsBtn.parentElement;

    // Remove any stale trigger left from an earlier injection before inserting ours.
    for (const stale of document.querySelectorAll<HTMLButtonElement>(`[${LAUNCHER_BUTTON_ATTR}]`)) {
      if (stale !== triggerButton) {
        stale.remove();
      }
    }

    if (!triggerButton) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute(LAUNCHER_BUTTON_ATTR, 'true');
      btn.innerHTML =
        `<span class="shrink-0 flex items-center"><span class="flex shrink-0 [&_svg]:size-4">${WALLPAPER_ICON_SVG}</span></span>` +
        '<span class="truncate">Wallpapers</span>';
      btn.addEventListener('click', () => {
        toggleModal();
      });
      triggerButton = btn;
    }

    if (triggerButton.className !== settingsBtn.className) {
      triggerButton.className = settingsBtn.className;
    }

    if (triggerButton.parentElement !== parent || triggerButton.nextElementSibling !== settingsBtn) {
      parent.insertBefore(triggerButton, settingsBtn);
    }
  }

  function scheduleTriggerSync(): void {
    if (destroyed || syncFrameId !== null) {
      return;
    }

    syncFrameId = requestAnimationFrame(() => {
      syncFrameId = null;
      ensureSidebarTrigger();
    });
  }

  function startObserver(): void {
    if (mutationObserver || destroyed) {
      return;
    }

    const target = document.body ?? document.documentElement;
    mutationObserver = new MutationObserver(() => {
      if (!triggerButton || !triggerButton.isConnected) {
        scheduleTriggerSync();
      }
    });
    mutationObserver.observe(target, { childList: true, subtree: true });
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && modalBackdrop && modalBackdrop.dataset.open === 'true') {
      closeModal();
    }
  }

  window.addEventListener('keydown', handleWindowKeydown);

  function syncPanelUrl(panelUrl: string): void {
    if (destroyed || !panelUrl) {
      return;
    }

    const changed = currentPanelUrl !== panelUrl;
    currentPanelUrl = panelUrl;
    ensureStyle();
    ensureSidebarTrigger();
    startObserver();

    if (changed && modalIframe) {
      modalIframe.src = panelUrl;
    }
  }

  function destroy(): void {
    destroyed = true;

    window.removeEventListener('keydown', handleWindowKeydown);

    if (syncFrameId !== null) {
      cancelAnimationFrame(syncFrameId);
      syncFrameId = null;
    }

    mutationObserver?.disconnect();
    mutationObserver = null;

    removeModalImmediately();

    triggerButton?.remove();
    triggerButton = null;
    for (const stale of document.querySelectorAll(`[${LAUNCHER_BUTTON_ATTR}]`)) {
      stale.remove();
    }

    styleElement?.remove();
    styleElement = null;
    document.getElementById(LAUNCHER_STYLE_ID)?.remove();
  }

  return {
    syncPanelUrl,
    destroy,
  };
}
