import type { NativeStatus, OutputSettings } from './native-audio.ts';

export const pinnedOutput = (output: OutputSettings) => output.backend === 'asio' ||
  (output.backend === 'wasapi' && output.wasapiDevice !== 'default');

// A default endpoint can itself be a USB DAC. A new default must not inherit
// its exclusive format, DSD carrier or forced unity gain.
export const protectedDefault = (output: OutputSettings) => output.backend === 'wasapi' &&
  output.wasapiDevice === 'default' && (output.wasapiMode === 'exclusive' ||
    output.wasapiDsdMode === 'dop' || output.processing.bitPerfect);

// Pass the sentinel, not the first endpoint or a cached default ID. The native
// host resolves eRender/eConsole when it actually opens the stream. A different
// device must not receive a DAC's bitstream or forced full-scale output.
export function windowsOutput(preferred: OutputSettings): OutputSettings {
  const { wasapiDefaultId: _binding, ...settings } = preferred;
  return { ...settings, backend: 'wasapi', wasapiDevice: 'default', wasapiMode: 'shared',
    wasapiDsdMode: 'pcm', processing: { ...preferred.processing, bitPerfect: false } };
}

export function resolveOutput(preferred: OutputSettings, status: NativeStatus) {
  if (!status.available) return;
  if (protectedDefault(preferred)) {
    const endpoint = status.wasapiDevices?.find(d => d.isDefault);
    if (!endpoint?.id || endpoint.id === 'default' || status.wasapiError || status.wasapiAvailable === false) return;
    const id = preferred.wasapiDefaultId ?? endpoint.id;
    return { preferred: { ...preferred, wasapiDefaultId: id }, fallback: endpoint.id !== id };
  }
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
  if (backend === 'wasapi') return /HRESULT 0x88890004\b|指定的WASAPI播放设备不可用(?: \(HRESULT 0x80070490\))?$/i.test(message);
  return backend === 'asio' && /^(?:ASIO driver unavailable(?: \((?:3|23)\))?|ASIO driver identity changed)$/i.test(message);
}

export const driverReset = (message: string) => /^ASIO device changed or requested reset\b/i.test(message);
export const renderCallbackFailed = (message: string) => message === 'WASAPI PCM render callback failed';

export async function readOutputDevices(): Promise<NativeStatus> {
  try {
    const response = await fetch('/api/native/status', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    const status = await response.json();
    if (!response.ok || !status || !Array.isArray(status.devices)) throw new Error(status?.error || `HTTP ${response.status}`);
    return status;
  } catch (error) {
    return { available: false, devices: [], error: (error as Error).message };
  }
}

/** Share only outstanding work, not an old device list. A hotplug arriving
 * during a read fences that result for every waiter, including play/resume. */
export class OutputDeviceProbe {
  private pending?: Promise<NativeStatus | undefined>;
  private revision = 0;
  private dirty = false;
  current?: NativeStatus;

  invalidate() {
    if (this.pending) this.dirty = true;
    return !!this.pending;
  }

  reset() {
    this.revision++;
    this.pending = undefined;
  }

  read(changed = false, supplied?: NativeStatus) {
    if (supplied) {
      this.reset();
      this.current = supplied;
      return Promise.resolve(supplied);
    }
    if (this.pending) {
      if (changed) this.dirty = true;
      return this.pending;
    }
    return this.pending = this.scan(this.revision);
  }

  private async scan(revision: number) {
    let status: NativeStatus;
    do {
      this.dirty = false;
      status = await readOutputDevices();
      if (revision !== this.revision) return;
    } while (this.dirty);
    this.pending = undefined;
    this.current = status;
    return status;
  }
}
