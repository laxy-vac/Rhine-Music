import type { NativeStatus, OutputSettings } from './native-audio.ts';

export const pinnedOutput = (output: OutputSettings) => output.backend === 'asio' ||
  (output.backend === 'wasapi' && output.wasapiDevice !== 'default');

// Pass the sentinel, not the first endpoint or a cached default ID. The native
// host resolves eRender/eConsole when it actually opens the stream. A different
// device must not receive a DAC's bitstream or forced full-scale output.
export function windowsOutput(preferred: OutputSettings): OutputSettings {
  return { ...preferred, backend: 'wasapi', wasapiDevice: 'default', wasapiMode: 'shared',
    wasapiDsdMode: 'pcm', processing: { ...preferred.processing, bitPerfect: false } };
}

export function resolveOutput(preferred: OutputSettings, status: NativeStatus) {
  if (!status.available) return;
  if (!pinnedOutput(preferred)) return { preferred, fallback: false };
  if (preferred.backend === 'wasapi') {
    // An enumeration error is not evidence of an unplugged device.
    if (status.wasapiError || status.wasapiAvailable === false || !Array.isArray(status.wasapiDevices)) return;
    return { preferred, fallback: !status.wasapiDevices.some(d => d.id === preferred.wasapiDevice) };
  }
  if (!Array.isArray(status.devices)) return;
  // BASS ASIO indices can change after a driver is removed. Learn the name
  // for old index-only preferences, but never guess between duplicate names.
  const byIndex = status.devices.find(d => d.id === preferred.device);
  const name = preferred.asioDriverName;
  const matching = name ? status.devices.filter(d => d.name === name) : [];
  const driver = !name || byIndex?.name === name ? byIndex : matching.length === 1 ? matching[0] : undefined;
  if (!driver) return { preferred, fallback: true };
  return { preferred: { ...preferred, device: driver.id, asioDriverName: driver.name }, fallback: false };
}

export function deviceLost(message: string, backend: OutputSettings['backend']) {
  // These are the host's endpoint lookup, AUDCLNT_E_DEVICE_INVALIDATED and
  // driver loss errors, not unsupported formats, busy devices or decoder errors.
  if (backend === 'wasapi') return /指定的WASAPI播放设备不可用|HRESULT 0x88890004\b/i.test(message);
  return backend === 'asio' && /ASIO driver unavailable(?: \((?:3|23|-1)\))?$|ASIO device changed or requested reset/i.test(message);
}

export async function readOutputDevices(): Promise<NativeStatus> {
  try {
    const response = await fetch('/api/native/status', { cache: 'no-store' });
    const status = await response.json();
    if (!response.ok || !status || !Array.isArray(status.devices)) throw new Error(status?.error || `HTTP ${response.status}`);
    return status;
  } catch (error) {
    return { available: false, devices: [], error: (error as Error).message };
  }
}
