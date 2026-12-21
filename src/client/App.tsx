import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_ROOM_ID,
  PRESET_ROOMS,
  normalizeRoomId,
} from "../shared/protocol.ts";
import { HostView } from "./components/HostView.tsx";
import { ListenerView } from "./components/ListenerView.tsx";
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
    parseRoute(location.pathname),
  );

  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [showManualJoin, setShowManualJoin] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);

  const strings = getStrings(uiLang);

  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#081224" : "#f6f4ef");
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
    if (!showSettings && !showInfo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowSettings(false);
      setShowInfo(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showSettings, showInfo]);

  useEffect(() => {
    if (!showSettings) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!settingsMenuRef.current?.contains(event.target as Node)) {
        setShowSettings(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [showSettings]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigate(path: string): void {
    if (location.pathname !== path) {
      history.pushState(null, "", path);
    }
    setRoute(parseRoute(path));
    window.scrollTo(0, 0);
  }

  function selectUiLang(next: UiLang): void {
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

  return (
    <div className="app-root">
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
              route.kind === "home" || route.kind === "listener"
                ? "btn-primary"
                : "btn-secondary"
            }
            aria-current={
              route.kind === "home" || route.kind === "listener"
                ? "page"
                : undefined
            }
            onClick={() => navigate("/")}
          >
            {strings.navJoin}
          </button>
          <button
            type="button"
            className={route.kind === "host" ? "btn-primary" : "btn-secondary"}
            aria-current={route.kind === "host" ? "page" : undefined}
            onClick={() => {
              if (route.kind === "host") return;
              navigate("/host");
            }}
          >
            {strings.navHost}
          </button>
        </nav>

        <div className="header-actions">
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
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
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
            onClick={() => {
              setShowSettings(false);
              setShowInfo(true);
            }}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 16v-4M12 8h.01" />
            </svg>
          </button>
          <div className="settings-menu" ref={settingsMenuRef}>
            <button
              type="button"
              className="icon-btn"
              aria-label={strings.settings}
              aria-haspopup="dialog"
              aria-expanded={showSettings}
              onClick={() => setShowSettings((open) => !open)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51.99H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
              </svg>
            </button>

            {showSettings ? (
              <div
                className="settings-dropdown"
                role="dialog"
                aria-label={strings.settings}
              >
                <div className="settings-dropdown-section">
                  <span className="settings-dropdown-label">
                    {strings.uiLanguage}
                  </span>
                  <div className="segmented settings-lang-switch">
                    <button
                      type="button"
                      className={
                        uiLang === "en" ? "seg-btn seg-active" : "seg-btn"
                      }
                      aria-pressed={uiLang === "en"}
                      onClick={() => selectUiLang("en")}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      className={
                        uiLang === "ko" ? "seg-btn seg-active" : "seg-btn"
                      }
                      aria-pressed={uiLang === "ko"}
                      onClick={() => selectUiLang("ko")}
                    >
                      한국어
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {route.kind === "listener" ? (
        <ListenerView roomId={route.roomId} strings={strings} />
      ) : route.kind === "host" ? (
        <HostView
          initialRoomId={route.roomId}
          strings={strings}
          onRoomChange={(roomId) => {
            history.replaceState(null, "", `/host/${roomId}`);
            setRoute({ kind: "host", roomId });
          }}
        />
      ) : (
        <main className="page-shell home-shell">
          <section className="hero-section">
            <img
              src="/icon.svg"
              alt=""
              width={84}
              height={84}
              className="hero-icon"
            />
            <p className="eyebrow">{strings.tagline}</p>
            <h1 className="hero-title">{strings.homeHeroTitle}</h1>
            <p className="hero-body">{strings.homeHeroBody}</p>
          </section>

          <section className="card-surface join-card">
            <h2 className="join-card-title">{strings.joinRoomTitle}</h2>
            <div className="preset-list">
              {PRESET_ROOMS.map((roomId, index) => (
                <button
                  key={roomId}
                  type="button"
                  className={
                    index === 0
                      ? "btn-primary preset-btn preset-btn-primary"
                      : "btn-secondary preset-btn"
                  }
                  onClick={() => navigate(`/r/${roomId}`)}
                >
                  <span className="preset-btn-label">
                    {strings.presetRoomLabels[roomId]}
                  </span>
                  <span className="preset-btn-code">/r/{roomId} →</span>
                </button>
              ))}
            </div>

            <div className="manual-join">
              <button
                type="button"
                className="manual-join-toggle"
                aria-expanded={showManualJoin}
                onClick={() => {
                  setShowManualJoin((open) => !open);
                  setJoinError(null);
                }}
              >
                <span>{strings.manualJoinToggle}</span>
                <span aria-hidden="true">{showManualJoin ? "▴" : "▾"}</span>
              </button>

              {showManualJoin ? (
                <form className="join-form" onSubmit={handleJoin}>
                  <label htmlFor="join-room" className="sr-only">
                    {strings.roomCodeLabel}
                  </label>
                  <input
                    id="join-room"
                    type="text"
                    value={joinInput}
                    onChange={(event) => setJoinInput(event.target.value)}
                    placeholder={strings.roomCodePlaceholder}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoFocus
                  />
                  <button type="submit" className="btn-primary">
                    {strings.joinButton}
                  </button>
                </form>
              ) : null}
              {showManualJoin && joinError ? (
                <p className="error-text">{joinError}</p>
              ) : null}
            </div>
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
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="modal-body">
              <p className="hint-text">© 2026 {strings.appName}</p>
              <p className="hint-text">{strings.onDeviceNote}</p>

              <details className="licenses-section">
                <summary>{strings.licensesModelsHeading}</summary>
                <ul className="licenses-list">
                  <li>
                    <a
                      href="https://huggingface.co/onnx-community/whisper-large-v3-turbo"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Whisper (large-v3-turbo / small / base / tiny)
                    </a>
                    <span>OpenAI · onnx-community — MIT / Apache-2.0</span>
                  </li>
                  <li>
                    <a
                      href="https://huggingface.co/onnx-community/HY-MT1.5-1.8B-ONNX"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      HY-MT1.5-1.8B
                    </a>
                    <span>
                      Tencent · onnx-community — Hunyuan Community License
                    </span>
                  </li>
                  <li>
                    <a
                      href="https://huggingface.co/onnx-community/silero-vad"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Silero VAD
                    </a>
                    <span>Silero Team · onnx-community — MIT</span>
                  </li>
                  <li>
                    <a
                      href="https://huggingface.co/Xenova/nllb-200-distilled-600M"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      NLLB-200 (distilled-600M)
                    </a>
                    <span>Meta AI · Xenova — CC-BY-NC-4.0</span>
                  </li>
                  <li>
                    <a
                      href="https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Supertonic 2 TTS
                    </a>
                    <span>Supertone · onnx-community — OpenRAIL-M</span>
                  </li>
                </ul>
                <p className="hint-text">{strings.licensesNonCommercialNote}</p>
              </details>

              <details className="licenses-section">
                <summary>{strings.licensesLibrariesHeading}</summary>
                <ul className="licenses-list">
                  <li>
                    <span>React &amp; React DOM</span>
                    <span>Meta — MIT</span>
                  </li>
                  <li>
                    <span>Transformers.js</span>
                    <span>Hugging Face — Apache-2.0</span>
                  </li>
                  <li>
                    <span>ONNX Runtime Web</span>
                    <span>Microsoft — MIT</span>
                  </li>
                  <li>
                    <span>uqr</span>
                    <span>Anthony Fu — MIT</span>
                  </li>
                  <li>
                    <span>Wrangler</span>
                    <span>Cloudflare — MIT OR Apache-2.0</span>
                  </li>
                </ul>
                <p className="hint-text">{strings.licensesBrowserNote}</p>
              </details>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
