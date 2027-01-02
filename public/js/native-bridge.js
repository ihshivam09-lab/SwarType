// Lightweight bridge between Swar Type's web app and the native Android VoiceOverlayPlugin.
// Safely no-ops on regular desktop/mobile browsers so web deployments stay unaffected.

function getPlugin() {
  return globalThis.Capacitor?.Plugins?.VoiceOverlay || null;
}

export function isNativeAndroid() {
  try {
    const cap = globalThis.Capacitor;
    return Boolean(cap?.isNativePlatform?.() && cap?.getPlatform?.() === "android" && getPlugin());
  } catch {
    return false;
  }
}

export async function getNativeStatus() {
  const plugin = getPlugin();
  if (!plugin) {
    return {
      available: false,
      overlayGranted: false,
      accessibilityEnabled: false,
      micGranted: false,
      overlayRunning: false,
      alwaysOn: false,
      autoListenOnFocus: false,
      batteryUnrestricted: true,
    };
  }
  try {
    const status = await plugin.getPermissionStatus();
    return { available: true, ...status };
  } catch {
    return {
      available: false,
      overlayGranted: false,
      accessibilityEnabled: false,
      micGranted: false,
      overlayRunning: false,
      alwaysOn: false,
      autoListenOnFocus: false,
      batteryUnrestricted: true,
    };
  }
}

export async function requestOverlayPermission() {
  const plugin = getPlugin();
  if (!plugin) return null;
  try {
    await plugin.requestMicPermission();
  } catch {}
  return plugin.requestOverlayPermission();
}

export async function openAccessibilitySettings() {
  const plugin = getPlugin();
  if (!plugin) return null;
  return plugin.openAccessibilitySettings();
}

export async function requestBatteryUnrestricted() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.requestIgnoreBatteryOptimizations !== "function") return null;
  return plugin.requestIgnoreBatteryOptimizations();
}

export async function setFloatingBubble(enabled) {
  const plugin = getPlugin();
  if (!plugin) return null;
  return enabled ? plugin.startOverlay() : plugin.stopOverlay();
}

export async function setBubbleAlwaysOn(enabled) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.setAlwaysOn !== "function") return null;
  return plugin.setAlwaysOn({ enabled: Boolean(enabled) });
}

export async function setAutoListenOnFocus(enabled) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.setAutoListenOnFocus !== "function") return null;
  return plugin.setAutoListenOnFocus({ enabled: Boolean(enabled) });
}

export async function resetBubblePosition() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.resetOverlayPosition !== "function") return null;
  return plugin.resetOverlayPosition();
}

export async function updateBubbleState(listening, label) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.updateOverlayState({ listening, label });
  } catch {}
}

export async function updateLiveSystemText(text, isFinal = false) {
  const plugin = getPlugin();
  if (!plugin || !text) return { inserted: false, copied: false };
  try {
    return await plugin.insertText({ text, live: true, final: Boolean(isFinal) });
  } catch {
    return { inserted: false, copied: false };
  }
}

export async function resetLiveSystemSession() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.resetLiveSession !== "function") return;
  try {
    await plugin.resetLiveSession();
  } catch {}
}

export async function autoInsertSystemText(text) {
  const plugin = getPlugin();
  if (!plugin || !text) return { inserted: false, copied: false };
  try {
    return await plugin.insertText({ text, live: false, final: true });
  } catch {
    return { inserted: false, copied: false };
  }
}

export function bindBubbleListeners({
  onToggle,
  onHoldStart,
  onHoldStop,
  onDismiss,
  onAutoListenStart,
  onAutoListenStop,
} = {}) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.addListener !== "function") return;
  if (onToggle) plugin.addListener("bubbleToggle", () => onToggle());
  if (onHoldStart) plugin.addListener("bubbleHoldStart", () => onHoldStart());
  if (onHoldStop) plugin.addListener("bubbleHoldStop", () => onHoldStop());
  if (onDismiss) plugin.addListener("overlayDismissed", () => onDismiss());
  if (onAutoListenStart) plugin.addListener("autoListenStart", () => onAutoListenStart());
  if (onAutoListenStop) plugin.addListener("autoListenStop", () => onAutoListenStop());
}

export async function getNativeSecurityStatus() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.getSecurityStatus !== "function") {
    return { available: false, signatureVerified: false, tampered: false };
  }
  try {
    const res = await plugin.getSecurityStatus();
    return { available: true, ...res };
  } catch {
    return { available: false, signatureVerified: false, tampered: false };
  }
}
