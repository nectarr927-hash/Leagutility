import crypto from 'node:crypto';
import net from 'node:net';

export interface ObsBridgeStatus {
  available: boolean;
  host: string;
  port: number;
  mode: 'obs-websocket' | 'obs-sidecar' | 'browser-capture';
  recording: boolean;
  replayBufferActive: boolean;
  autoRecord: boolean;
  engineInstalled: boolean;
  engineInstalling: boolean;
  engineLabel: string;
  encoder: string;
  lastOutputPath: string | null;
  lastClipPath: string | null;
  message: string;
}

const DEFAULT_OBS_HOST = '127.0.0.1';
const DEFAULT_OBS_PORT = 4455;
const PROBE_TIMEOUT_MS = 800;
const WS_OP_TIMEOUT_MS = 4500;

/**
 * Probes whether a local OBS Studio WebSocket v5 server is listening on loopback.
 */
export function probeObsWebSocket(
  host = DEFAULT_OBS_HOST,
  port = DEFAULT_OBS_PORT
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function buildObsAuthString(password: string, salt: string, challenge: string): string {
  const secretHash = crypto.createHash('sha256').update(password + salt).digest('base64');
  return crypto.createHash('sha256').update(secretHash + challenge).digest('base64');
}

interface ObsRpcResponse {
  ok: boolean;
  responseData?: Record<string, unknown>;
  error?: string;
}

/**
 * Sends a single OBS WebSocket v5 request (rpcVersion 1) over loopback.
 * Uses Node 22 native WebSocket with zero external runtime dependencies.
 */
async function sendObsRequest(
  host: string,
  port: number,
  password: string,
  requestType: 'StartRecord' | 'StopRecord' | 'GetRecordStatus'
): Promise<ObsRpcResponse> {
  if (typeof WebSocket === 'undefined') {
    return { ok: false, error: 'WebSocket client is unavailable in this Node runtime.' };
  }

  return new Promise((resolve) => {
    let settled = false;
    const reqId = `leagutility_${Date.now()}`;
    const ws = new WebSocket(`ws://${host}:${port}`);

    const finish = (res: ObsRpcResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: `OBS WebSocket request (${requestType}) timed out.` });
    }, WS_OP_TIMEOUT_MS);

    ws.onerror = () => {
      finish({ ok: false, error: `Could not connect to OBS WebSocket on ${host}:${port}.` });
    };

    ws.onclose = () => {
      if (!settled) {
        finish({ ok: false, error: 'OBS WebSocket connection closed before completing.' });
      }
    };

    ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const op = msg.op;
      const d = (msg.d ?? {}) as Record<string, unknown>;

      // Op 0: Hello -> send Op 1 Identify
      if (op === 0) {
        const authObj = d.authentication as { challenge?: string; salt?: string } | undefined;
        const identifyData: Record<string, unknown> = { rpcVersion: 1 };
        if (authObj?.challenge && authObj?.salt) {
          if (!password) {
            finish({
              ok: false,
              error: 'OBS WebSocket requires a password. Set OBS_WS_PASSWORD in your local .env file.',
            });
            return;
          }
          identifyData.authentication = buildObsAuthString(
            password,
            authObj.salt,
            authObj.challenge
          );
        }
        ws.send(JSON.stringify({ op: 1, d: identifyData }));
        return;
      }

      // Op 2: Identified -> send Op 6 Request
      if (op === 2) {
        ws.send(
          JSON.stringify({
            op: 6,
            d: {
              requestType,
              requestId: reqId,
            },
          })
        );
        return;
      }

      // Op 7: RequestResponse
      if (op === 7 && d.requestId === reqId) {
        const status = (d.requestStatus ?? {}) as { result?: boolean; comment?: string; code?: number };
        if (status.result) {
          finish({
            ok: true,
            responseData: (d.responseData ?? {}) as Record<string, unknown>,
          });
        } else {
          // OBS code 500 = OutputRunning (already recording), 501 = OutputNotRunning
          finish({
            ok: false,
            error: status.comment || `OBS rejected ${requestType} (code ${status.code ?? 'unknown'}).`,
          });
        }
      }
    };
  });
}

export class ObsRecorderBridge {
  private readonly host: string;
  private readonly port: number;
  private readonly password: string;
  private lastAvailable = false;
  private recording = false;
  private autoRecord = true;

  constructor(options?: { host?: string; port?: number; password?: string }) {
    this.host = options?.host ?? process.env.OBS_WS_HOST ?? DEFAULT_OBS_HOST;
    this.port = Number(options?.port ?? process.env.OBS_WS_PORT ?? DEFAULT_OBS_PORT);
    this.password = (options?.password ?? process.env.OBS_WS_PASSWORD ?? '').trim();
    if (process.env.AUTO_RECORD_ENABLED === 'false') {
      this.autoRecord = false;
    }
  }

  public setAutoRecord(enabled: boolean): void {
    this.autoRecord = enabled;
  }

  public isAutoRecordEnabled(): boolean {
    return this.autoRecord;
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public isAvailable(): boolean {
    return this.lastAvailable;
  }

  public async getStatus(): Promise<ObsBridgeStatus> {
    this.lastAvailable = await probeObsWebSocket(this.host, this.port);
    if (this.lastAvailable) {
      const recRes = await sendObsRequest(this.host, this.port, this.password, 'GetRecordStatus');
      if (recRes.ok && typeof recRes.responseData?.outputActive === 'boolean') {
        this.recording = recRes.responseData.outputActive;
      }
      return {
        available: true,
        host: this.host,
        port: this.port,
        mode: 'obs-websocket',
        recording: this.recording,
        replayBufferActive: false,
        autoRecord: this.autoRecord,
        engineInstalled: true,
        engineInstalling: false,
        engineLabel: 'OBS WebSocket (External)',
        encoder: 'auto',
        lastOutputPath: null,
        lastClipPath: null,
        message: `Local OBS WebSocket connected on ${this.host}:${this.port}. Auto-record ${this.autoRecord ? 'enabled' : 'paused'}.`,
      };
    }

    this.recording = false;
    return {
      available: false,
      host: this.host,
      port: this.port,
      mode: 'browser-capture',
      recording: false,
      replayBufferActive: false,
      autoRecord: this.autoRecord,
      engineInstalled: false,
      engineInstalling: false,
      engineLabel: 'Web Preview',
      encoder: 'auto',
      lastOutputPath: null,
      lastClipPath: null,
      message:
        'Native OBS background engine runs inside the Windows desktop app.',
    };
  }

  public async startRecording(): Promise<{ ok: boolean; error?: string }> {
    const available = await probeObsWebSocket(this.host, this.port);
    this.lastAvailable = available;
    if (!available) {
      return {
        ok: false,
        error: 'OBS WebSocket is not running on 127.0.0.1:4455.',
      };
    }
    const res = await sendObsRequest(this.host, this.port, this.password, 'StartRecord');
    if (res.ok) {
      this.recording = true;
      return { ok: true };
    }
    return { ok: false, error: res.error };
  }

  public async stopRecording(): Promise<{ ok: boolean; outputPath?: string; error?: string }> {
    const available = await probeObsWebSocket(this.host, this.port);
    this.lastAvailable = available;
    if (!available) {
      this.recording = false;
      return {
        ok: false,
        error: 'OBS WebSocket is not running on 127.0.0.1:4455.',
      };
    }
    const res = await sendObsRequest(this.host, this.port, this.password, 'StopRecord');
    this.recording = false;
    if (res.ok) {
      const outputPath =
        typeof res.responseData?.outputPath === 'string' ? res.responseData.outputPath : undefined;
      return { ok: true, outputPath };
    }
    return { ok: false, error: res.error };
  }
}
