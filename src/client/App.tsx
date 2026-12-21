import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  DEFAULT_ROOM_ID,
  PRESET_ROOMS,
  type RoomStatus,
  normalizeRoomId,
} from "../shared/protocol.ts";
import { ListenerView } from "./components/ListenerView.tsx";
import { CloseIcon } from "./components/TranscriptFeed.tsx";

const HostView = lazy(() =>
  import("./components/HostView.tsx").then((m) => ({ default: m.HostView })),
);
import {
  type UiLang,
  getInitialUiLang,
  getStrings,
  saveUiLang,
} from "./lib/i18n.ts";

type Route =
  | { kind: "home" }
  | { kind: "listener"; roomId: string }
  | { kind: "host"; roomId: string };

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parseRoute(pathname: string): Route {
  if (/^\/host\/?$/.test(pathname)) {
    return { kind: "host", roomId: DEFAULT_ROOM_ID };
  }
  const hostMatch = /^\/host\/([^/]+)\/?$/.exec(pathname);
  if (hostMatch) {
    const decoded = safeDecodeSegment(hostMatch[1]);
    const roomId = decoded ? normalizeRoomId(decoded) : null;
    if (roomId) return { kind: "host", roomId };
  }
  const listenerMatch = /^\/r\/([^/]+)\/?$/.exec(pathname);
  if (listenerMatch) {
    const decoded = safeDecodeSegment(listenerMatch[1]);
    const roomId = decoded ? normalizeRoomId(decoded) : null;
    if (roomId) return { kind: "listener", roomId };
  }
  return { kind: "home" };
}

function isReloadNavigation(): boolean {
  const entry = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  return entry?.type === "reload";
}

type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "gnt-theme";

function getInitialTheme(): Theme {
  const preset = document.documentElement.dataset.theme;
  if (preset === "light" || preset === "dark") return preset;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage restrictions.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function App() {
  const [uiLang, setUiLang] = useState<UiLang>(getInitialUiLang);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [route, setRoute] = useState<Route>(() =>
    isReloadNavigation() ? { kind: "home" } : parseRoute(location.pathname),
  );

  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [presetStatuses, setPresetStatuses] = useState<
    Record<string, RoomStatus>
  >({});
  const [showInfo, setShowInfo] = useState(false);
  const [hostSettingsOpen, setHostSettingsOpen] = useState(false);
  const [hostShowSetup, setHostShowSetup] = useState(true);
  const closeHostSettings = useCallback(() => setHostSettingsOpen(false), []);

  const strings = getStrings(uiLang);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#18202c" : "#ffffff");
  }, [theme]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => {
      try {
        if (localStorage.getItem(THEME_STORAGE_KEY)) return;
      } catch {
        // Ignore storage restrictions.
      }
      setTheme(event.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (route.kind !== "host") {
      setHostSettingsOpen(false);
      setHostShowSetup(true);
    }
  }, [route.kind]);

  useEffect(() => {
    if (!showInfo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowInfo(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showInfo]);

  useEffect(() => {
    if (isReloadNavigation() && location.pathname !== "/") {
      history.replaceState(null, "", "/");
    }
    const onPopState = () => {
      setRoute(parseRoute(location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (route.kind !== "home") return;
    let cancelled = false;
    void Promise.all(
      PRESET_ROOMS.map(async (roomId) => {
        try {
          const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
            cache: "no-store",
          });
          if (!res.ok) return null;
          return (await res.json()) as RoomStatus;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      const next: Record<string, RoomStatus> = {};
      for (const status of results) {
        if (status) next[status.roomId] = status;
      }
      setPresetStatuses(next);
    });
    return () => {
      cancelled = true;
    };
  }, [route.kind]);

  function navigate(path: string): void {
    if (location.pathname !== path) {
      history.pushState(null, "", path);
    }
    setRoute(parseRoute(path));
    window.scrollTo(0, 0);
  }

  function toggleUiLang(): void {
    const next: UiLang = uiLang === "en" ? "ko" : "en";
    setUiLang(next);
    saveUiLang(next);
  }

  function toggleTheme(): void {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors.
    }
  }

  function handleJoin(event: React.FormEvent): void {
    event.preventDefault();
    const normalized = normalizeRoomId(joinInput);
    if (!normalized) {
      setJoinError(strings.invalidRoomError);
      return;
    }
    setJoinError(null);
    navigate(`/r/${normalized}`);
  }

  const utilityActions = (
    <>
      <button
        type="button"
        className="icon-btn lang-btn"
        aria-label={strings.switchUiLang}
        title={strings.switchUiLang}
        onClick={toggleUiLang}
      >
        {strings.switchUiLangShort}
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={
          theme === "dark" ? strings.switchToLight : strings.switchToDark
        }
        onClick={toggleTheme}
      >
        {theme === "dark" ? (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
        ) : (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={strings.infoButton}
        aria-haspopup="dialog"
        aria-expanded={showInfo}
        onClick={() => setShowInfo(true)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 16v-4M12 8h.01" />
        </svg>
      </button>
    </>
  );

  return (
    <div className="app-root">
      {route.kind !== "listener" ? (
        <header className="top-bar no-print">
          <button
            type="button"
            className="brand-link"
            onClick={() => navigate("/")}
          >
            <img
              src="/icon.svg"
              alt=""
              width={28}
              height={28}
              className="brand-icon"
            />
            <span className="brand-name">{strings.appName}</span>
          </button>

          <nav className="header-nav" aria-label="Primary">
            <button
              type="button"
              className={
                route.kind === "home" ? "icon-btn icon-btn-active" : "icon-btn"
              }
              aria-current={route.kind === "home" ? "page" : undefined}
              onClick={() => navigate("/")}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 10.5 12 3l9 7.5" />
                <path d="M5 9.5V19a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
              </svg>
              <span>{strings.navHome}</span>
            </button>
            <button
              type="button"
              className={
                route.kind === "host" ? "icon-btn icon-btn-active" : "icon-btn"
              }
              aria-current={route.kind === "host" ? "page" : undefined}
              onClick={() => {
                if (route.kind === "host") {
                  setHostShowSetup(true);
                  return;
                }
                navigate("/host");
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
              <span>{strings.navHost}</span>
            </button>
          </nav>

          <div className="header-actions">
            {utilityActions}
            {route.kind === "host" ? (
              <button
                type="button"
                className="icon-btn"
                aria-label={strings.hostSettingsTitle}
                title={strings.hostSettingsTitle}
                aria-haspopup="dialog"
                aria-expanded={hostSettingsOpen}
                onClick={() => setHostSettingsOpen(true)}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                </svg>
              </button>
            ) : null}
          </div>
        </header>
      ) : null}

      {route.kind === "listener" ? (
        <ListenerView
          roomId={route.roomId}
          strings={strings}
          onGoHome={() => navigate("/")}
          headerActions={utilityActions}
        />
      ) : route.kind === "host" ? (
        <Suspense fallback={<main className="page-shell" />}>
          <HostView
            initialRoomId={route.roomId}
            strings={strings}
            onRoomChange={(roomId) => {
              history.replaceState(null, "", `/host/${roomId}`);
              setRoute({ kind: "host", roomId });
            }}
            settingsOpen={hostSettingsOpen}
            onCloseSettings={closeHostSettings}
            showSetup={hostShowSetup}
            onShowSetupChange={setHostShowSetup}
          />
        </Suspense>
      ) : (
        <main className="page-shell home-shell">
          <section className="home-brand">
            <img
              src="/icon.svg"
              alt=""
              width={64}
              height={64}
              className="home-icon"
            />
            <h1 className="home-title">{strings.appName}</h1>
            <p className="home-subtitle">{strings.homeSubtitle}</p>
          </section>

          <section className="home-section">
            <h2 className="section-eyebrow">{strings.servicesHeading}</h2>
            <div className="service-list">
              {PRESET_ROOMS.map((roomId) => {
                const status = presetStatuses[roomId];
                const isLive = status?.live === true;
                const listeners = status?.listenerCount ?? 0;
                return (
                  <button
                    key={roomId}
                    type="button"
                    className="service-row"
                    onClick={() => navigate(`/r/${roomId}`)}
                  >
                    <span className="service-row-main">
                      <span className="service-row-title">
                        {strings.presetRoomLabels[roomId]}
                      </span>
                      <span className="service-row-meta">
                        <span
                          className={
                            isLive
                              ? "status-dot status-dot-live"
                              : "status-dot status-dot-idle"
                          }
                          aria-hidden="true"
                        />
                        {isLive ? (
                          <span className="service-live-text">
                            {strings.liveBadge}
                            {listeners > 0
                              ? ` · ${strings.listenersCount(listeners)}`
                              : ""}
                          </span>
                        ) : (
                          <span>{strings.roomStandby}</span>
                        )}
                      </span>
                    </span>
                    <svg
                      className="service-chevron"
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="home-section">
            <details className="manual-join-details">
              <summary className="manual-join-summary">
                {strings.codeJoinLabel}
              </summary>
              <form className="code-join-form" onSubmit={handleJoin}>
                <input
                  id="join-room"
                  type="text"
                  aria-label={strings.codeJoinLabel}
                  value={joinInput}
                  onChange={(event) => {
                    setJoinInput(event.target.value);
                    if (joinError) setJoinError(null);
                  }}
                  placeholder={strings.roomCodePlaceholder}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                />
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!joinInput.trim()}
                >
                  {strings.joinButton}
                </button>
              </form>
              {joinError ? <p className="error-text">{joinError}</p> : null}
            </details>
          </section>
        </main>
      )}

      {showInfo ? (
        <div
          className="modal-backdrop no-print"
          onClick={() => setShowInfo(false)}
        >
          <div
            className="modal-card modal-licenses"
            role="dialog"
            aria-modal="true"
            aria-labelledby="info-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="info-title">{strings.infoTitle}</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label={strings.close}
                onClick={() => setShowInfo(false)}
              >
                <CloseIcon />
              </button>
            </div>

            <div className="modal-body">
              <p className="hint-text">{strings.onDeviceNote}</p>

              <details className="licenses-section">
                <summary>{strings.licensesModelsHeading}</summary>
                <table className="licenses-table">
                  <thead>
                    <tr>
                      <th scope="col">{strings.licensesColName}</th>
                      <th scope="col">{strings.licensesColCreator}</th>
                      <th scope="col">{strings.licensesColLicense}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/onnx-community/whisper-large-v3-turbo"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Whisper large-v3 / turbo
                        </a>
                      </td>
                      <td>OpenAI</td>
                      <td>MIT / Apache-2.0</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://developer.chrome.com/docs/ai/translator-api"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Chrome Translator API
                        </a>
                      </td>
                      <td>Google</td>
                      <td>Chrome Built-in AI</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-ONNX"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          LFM2.5-1.2B-Instruct
                        </a>
                      </td>
                      <td>Liquid AI</td>
                      <td>LFM Open License v1.0</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          HY-MT1.5-1.8B
                        </a>
                      </td>
                      <td>Tencent</td>
                      <td>Hunyuan Community</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/onnx-community/Qwen3-4B-Instruct-2507-ONNX"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Qwen3-4B-Instruct
                        </a>
                      </td>
                      <td>Alibaba</td>
                      <td>Apache-2.0</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/onnx-community/silero-vad"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Silero VAD
                        </a>
                      </td>
                      <td>Silero</td>
                      <td>MIT</td>
                    </tr>
                    <tr>
                      <td>
                        <a
                          href="https://huggingface.co/Supertone/supertonic-3"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Supertonic 3
                        </a>
                      </td>
                      <td>Supertone</td>
                      <td>OpenRAIL-M</td>
                    </tr>
                  </tbody>
                </table>
              </details>

              <details className="licenses-section">
                <summary>{strings.licensesLibrariesHeading}</summary>
                <table className="licenses-table">
                  <thead>
                    <tr>
                      <th scope="col">{strings.licensesColName}</th>
                      <th scope="col">{strings.licensesColCreator}</th>
                      <th scope="col">{strings.licensesColLicense}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>React &amp; React DOM</td>
                      <td>Meta</td>
                      <td>MIT</td>
                    </tr>
                    <tr>
                      <td>Transformers.js</td>
                      <td>Hugging Face</td>
                      <td>Apache-2.0</td>
                    </tr>
                    <tr>
                      <td>ONNX Runtime Web</td>
                      <td>Microsoft</td>
                      <td>MIT</td>
                    </tr>
                    <tr>
                      <td>uqr</td>
                      <td>Anthony Fu</td>
                      <td>MIT</td>
                    </tr>
                    <tr>
                      <td>Wrangler</td>
                      <td>Cloudflare</td>
                      <td>MIT / Apache-2.0</td>
                    </tr>
                  </tbody>
                </table>
              </details>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
