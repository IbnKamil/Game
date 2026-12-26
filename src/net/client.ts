import type { GameConfig } from '../game/types';
import type { ClientMessage, MatchStateView, NetAction, RoomView, ServerMessage } from './protocol';
import { clearOnlineSession, saveOnlineSession } from './settings';

export interface OnlineHandlers {
  onRoom: (room: RoomView) => void;
  onState: (state: MatchStateView) => void;
  onError: (message: string) => void;
  onLeft: () => void;
  onClose: () => void;
}

export class OnlineClient {
  private socket: WebSocket | null = null;
  private token = '';
  private url = '';
  private name = '';
  private handlers: OnlineHandlers | null = null;
  private pending: Array<() => void> = [];

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  connect(url: string, name: string, handlers: OnlineHandlers, token?: string): Promise<void> {
    this.close(false);
    this.url = url;
    this.name = name;
    this.handlers = handlers;
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(url);
      this.socket = socket;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.close();
        reject(new Error('Сервер не ответил.'));
      }, 6000);
      socket.addEventListener('open', () => {
        this.send({ type: 'hello', token, name });
      });
      socket.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data)) as ServerMessage;
        if (msg.type === 'welcome') {
          this.token = msg.token;
          saveOnlineSession({ url: this.url, token: this.token, name: this.name });
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve();
          }
          for (const job of this.pending) job();
          this.pending = [];
          return;
        }
        if (msg.type === 'room') this.handlers?.onRoom(msg.room);
        else if (msg.type === 'state') this.handlers?.onState(msg.state);
        else if (msg.type === 'error') this.handlers?.onError(msg.message);
        else if (msg.type === 'left') {
          clearOnlineSession();
          this.handlers?.onLeft();
        }
      });
      socket.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error('Сервер недоступен.'));
      });
      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        this.handlers?.onClose();
      });
    });
  }

  createRoom(config: GameConfig): void {
    this.send({ type: 'createRoom', config });
  }

  joinRoom(code: string): void {
    this.send({ type: 'joinRoom', code });
  }

  quickMatch(config: GameConfig): void {
    this.send({ type: 'quickMatch', config });
  }

  startMatch(): void {
    this.send({ type: 'startMatch' });
  }

  act(action: NetAction): void {
    this.send({ type: 'action', action });
  }

  leave(): void {
    this.send({ type: 'leave' });
    clearOnlineSession();
  }

  close(clear = true): void {
    this.pending = [];
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    if (clear) clearOnlineSession();
  }

  private send(msg: ClientMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || (msg.type !== 'hello' && !this.token)) {
      this.handlers?.onError('Нет связи с сервером.');
      return;
    }
    this.socket.send(JSON.stringify(msg));
  }
}
