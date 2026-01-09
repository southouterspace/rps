// client/socket.ts

import type { ClientMessage, ServerMessage } from "../shared/types/messages";

let ws: WebSocket | null = null;
let messageHandler: ((message: ServerMessage) => void) | null = null;

export function connect(): void {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}`;

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    console.log("WebSocket connected");
    updateConnectionStatus(true);
  };

  ws.onclose = () => {
    console.log("WebSocket disconnected");
    updateConnectionStatus(false);
    setTimeout(() => connect(), 3000);
  };

  ws.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data) as ServerMessage;
      if (messageHandler) {
        messageHandler(message);
      }
    } catch (e) {
      console.error("Failed to parse message:", e);
    }
  };
}

export function send(message: ClientMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export function onMessage(handler: (message: ServerMessage) => void): void {
  messageHandler = handler;
}

function updateConnectionStatus(connected: boolean): void {
  const statusEl = document.getElementById("connection-status");
  if (statusEl) {
    statusEl.classList.remove("connected", "disconnected");
    statusEl.classList.add(connected ? "connected" : "disconnected");
  }

  const onlineBtn = document.getElementById("online-users-toggle");
  const onlineCount = document.getElementById("online-count");
  if (onlineBtn) {
    if (connected) {
      onlineBtn.classList.remove("bg-black", "text-terminal-gray");
      onlineBtn.classList.add("bg-terminal-green-dark", "text-terminal-green");
      onlineCount?.classList.remove("text-terminal-gray");
      onlineCount?.classList.add("text-terminal-green");
    } else {
      onlineBtn.classList.remove(
        "bg-terminal-green-dark",
        "text-terminal-green"
      );
      onlineBtn.classList.add("bg-black", "text-terminal-gray");
      onlineCount?.classList.remove("text-terminal-green");
      onlineCount?.classList.add("text-terminal-gray");
    }
  }
}
