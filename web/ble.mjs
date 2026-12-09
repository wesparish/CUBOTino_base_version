import { SERVICE, RX, TX, PROTOCOL } from './core.mjs';

export class LineDecoder {
  buffer = '';
  decoder = new TextDecoder();
  push(bytes) {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    if (this.buffer.length > 8192) { this.buffer = ''; throw new Error('Oversized robot response'); }
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();
    return lines.filter(Boolean).map(line => JSON.parse(line));
  }
}

export class Robot extends EventTarget {
  pending = new Map();
  sequence = 0;
  queue = Promise.resolve();
  connected = false;
  async connect() {
    if (!navigator.bluetooth) throw new Error('Use Chrome on Android with Bluetooth enabled.');
    this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
    this.device.addEventListener('gattserverdisconnected', () => this.disconnected());
    try {
      const server = await this.device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE);
      this.rx = await service.getCharacteristic(RX);
      this.tx = await service.getCharacteristic(TX);
      const decoder = new LineDecoder();
      this.tx.addEventListener('characteristicvaluechanged', event => {
        try {
          for (const message of decoder.push(event.target.value)) {
            if (message.id && this.pending.has(message.id)) {
              const { resolve, reject, timeout } = this.pending.get(message.id);
              clearTimeout(timeout);
              this.pending.delete(message.id);
              message.error ? reject(new Error(message.error)) : resolve(message);
            }
            this.dispatchEvent(new CustomEvent('message', { detail: message }));
          }
        } catch (error) { this.dispatchEvent(new CustomEvent('error', { detail: error })); }
      });
      await this.tx.startNotifications();
      this.connected = true;
      const hello = await this.request('hello');
      if (hello.protocol !== PROTOCOL) throw new Error('Firmware/web protocol mismatch. Update both together.');
      return hello;
    } catch (error) { this.disconnect(); throw error; }
  }
  disconnected() {
    this.connected = false;
    for (const p of this.pending.values()) { clearTimeout(p.timeout); p.reject(new Error('Robot disconnected')); }
    this.pending.clear();
    this.dispatchEvent(new Event('disconnect'));
  }
  disconnect() { this.device?.gatt?.disconnect(); this.disconnected(); }
  request(cmd, args = {}) {
    // One request/response at a time, including all 20-byte ATT fragments.
    const run = () => new Promise((resolve, reject) => {
      if (!this.connected) return reject(new Error('Connect to the robot first.'));
      const id = ++this.sequence;
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Robot did not acknowledge ${cmd}. Reconnect before retrying movement.`));
        this.disconnect();
      }, 10000);
      this.pending.set(id, { resolve, reject, timeout });
      (async () => {
        const data = new TextEncoder().encode(JSON.stringify({ id, cmd, ...args }) + '\n');
        for (let i = 0; i < data.length; i += 20) await this.rx.writeValueWithResponse(data.slice(i, i + 20));
      })().catch(error => {
        clearTimeout(timeout); this.pending.delete(id); reject(error); this.disconnect();
      });
    });
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }
}
