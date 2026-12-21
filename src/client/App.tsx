import { useEffect, useState } from "react";
import {
  DEFAULT_ROOM_ID,
  type Lang,
  generateRoomId,
  normalizeRoomId,
} from "../shared/protocol.ts";
import { HostView } from "./components/HostView.tsx";
import { ListenerView } from "./components/ListenerView.tsx";
import { getInitialUiLang, getStrings, saveUiLang } from "./lib/i18n.ts";

type Route =
  | { kind: "home" }
  | { kind: "listener"; roomId: string }
  | { kind: "host"; roomId: string };

function parseRoute(pathname: string): Route {
  const hostMatch = /^\/host\/([^/]+)\/?$/.exec(pathname);
  if (hostMatch) {
    const roomId = normalizeRoomId(decodeURIComponent(hostMatch[1]));
    if (roomId) return { kind: "host", roomId };
  }
  const listenerMatch = /^\/r\/([^/]+)\/?$/.exec(pathname);
  if (listenerMatch) {
    const roomId = normalizeRoomId(decodeURIComponent(listenerMatch[1]));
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

function tokenStorageKey(roomId: string): string {
  return `gnt-host-token:${roomId}`;
}

export function App() {
  const [uiLang, setUiLang] = useState<Lang>(getInitialUiLang);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [route, setRoute] = useState<Route>(() =>
    parseRoute(location.pathname),
  );

  const [joinInput, setJoinInput] = useState(DEFAULT_ROOM_ID);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [showHostForm, setShowHostForm] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showLicenses, setShowLicenses] = useState(false);
  const [hostRoomInput, setHostRoomInput] = useState(DEFAULT_ROOM_ID);
  const [passcode, setPasscode] = useState("");
  const [hostError, setHostError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [activeToken, setActiveToken] = useState<string | null>(() => {
    const initial = parseRoute(location.pathname);
    if (initial.kind !== "host") return null;
    try {
      return sessionStorage.getItem(tokenStorageKey(initial.roomId));
    } catch {
      return null;
    }
  });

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
    if (!showSettings && !showLicenses) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setShowSettings(false);
      setShowLicenses(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showSettings, showLicenses]);

  useEffect(() => {
    const onPopState = () => {
      const next = parseRoute(location.pathname);
      setRoute(next);
      if (next.kind === "host") {
        try {
          setActiveToken(sessionStorage.getItem(tokenStorageKey(next.roomId)));
        } catch {
          setActiveToken(null);
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigate(path: string, token?: string): void {
    history.pushState(null, "", path);
    const next = parseRoute(path);
    if (next.kind === "host" && token) {
      setActiveToken(token);
      try {
        sessionStorage.setItem(tokenStorageKey(next.roomId), token);
      } catch {
        // Ignore sessionStorage restrictions.
      }
    }
    setRoute(next);
  }

  function selectUiLang(next: Lang): void {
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

  async function handleClaimHost(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const trimmedPasscode = passcode.trim();
    if (!trimmedPasscode) {
      setHostError(strings.passcodeRequiredError);
      return;
    }
    const trimmedRoom = hostRoomInput.trim();
    if (trimmedRoom && !normalizeRoomId(trimmedRoom)) {
      setHostError(strings.invalidRoomError);
      return;
    }
    setHostError(null);
    setClaiming(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roomId: trimmedRoom || undefined,
          passcode: trimmedPasscode,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        roomId?: string;
        tokenHash?: string;
        error?: string;
      };
      if (!res.ok || !data.roomId || !data.tokenHash) {
        setHostError(data.error ?? strings.passcodeMismatch);
        return;
      }
      navigate(`/host/${data.roomId}`, data.tokenHash);
    } catch {
      setHostError(strings.passcodeMismatch);
    } finally {
      setClaiming(false);
    }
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
            width={32}
            height={32}
            className="brand-icon"
          />
          <span className="brand-name">{strings.appName}</span>
        </button>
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
            aria-label={strings.settings}
            aria-expanded={showSettings}
            onClick={() => setShowSettings(true)}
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
        </div>
      </header>

      {route.kind === "listener" ? (
        <ListenerView
          roomId={route.roomId}
          strings={strings}
          onBackHome={() => navigate("/")}
        />
      ) : route.kind === "host" && activeToken ? (
        <HostView
          roomId={route.roomId}
          hostTokenHash={activeToken}
          strings={strings}
          onBackHome={() => navigate("/")}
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

          <section className="card-surface">
            <h2>{strings.joinRoomTitle}</h2>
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
              />
              <button type="submit" className="btn-primary">
                {strings.joinButton}
              </button>
            </form>
            {joinError ? <p className="error-text">{joinError}</p> : null}
            <button
              type="button"
              className="btn-link"
              onClick={() => navigate(`/r/${DEFAULT_ROOM_ID}`)}
            >
              {strings.sanctuaryShortcut} →
            </button>
          </section>

          <section className="card-surface host-drawer">
            <button
              type="button"
              className="drawer-toggle"
              onClick={() => {
                setShowHostForm((open) => !open);
                if (route.kind === "host") setHostRoomInput(route.roomId);
              }}
            >
              <span>{strings.hostToggle}</span>
              <span>{showHostForm || route.kind === "host" ? "−" : "+"}</span>
            </button>

            {showHostForm || route.kind === "host" ? (
              <form
                className="host-setup-form"
                onSubmit={(event) => void handleClaimHost(event)}
              >
                <p className="hint-text">{strings.hostSetupHint}</p>
                <div className="field-row">
                  <label htmlFor="host-room">{strings.hostRoomLabel}</label>
                  <div className="input-with-btn">
                    <input
                      id="host-room"
                      type="text"
                      value={hostRoomInput}
                      onChange={(event) => setHostRoomInput(event.target.value)}
                      placeholder={DEFAULT_ROOM_ID}
                      autoCapitalize="none"
                      autoCorrect="off"
                    />
                    <button
                      type="button"
                      className="btn-chip"
                      onClick={() => setHostRoomInput(generateRoomId())}
                    >
                      {strings.randomRoomButton}
                    </button>
                  </div>
                </div>

                <div className="field-row">
                  <label htmlFor="host-passcode">
                    {strings.hostPasscodeLabel}
                  </label>
                  <input
                    id="host-passcode"
                    type="password"
                    value={passcode}
                    onChange={(event) => setPasscode(event.target.value)}
                    placeholder={strings.hostPasscodePlaceholder}
                    autoComplete="current-password"
                  />
                </div>

                {hostError ? <p className="error-text">{hostError}</p> : null}
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={claiming}
                >
                  {strings.startHostButton}
                </button>
              </form>
            ) : null}
          </section>

          <p className="footnote">{strings.onDeviceNote}</p>
        </main>
      )}

      <footer className="app-footer no-print">
        <span>© 2026 {strings.appName}</span>
      </footer>

      {showSettings ? (
        <div
          className="modal-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          onClick={() => setShowSettings(false)}
        >
          <div
            className="modal-card modal-settings"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="settings-title">{strings.settings}</h2>

            <div className="settings-modal-row">
              <span className="settings-modal-label">{strings.uiLanguage}</span>
              <div className="segmented">
                <button
                  type="button"
                  className={uiLang === "en" ? "seg-btn seg-active" : "seg-btn"}
                  onClick={() => selectUiLang("en")}
                >
                  English
                </button>
                <button
                  type="button"
                  className={uiLang === "ko" ? "seg-btn seg-active" : "seg-btn"}
                  onClick={() => selectUiLang("ko")}
                >
                  한국어
                </button>
              </div>
            </div>

            <div className="modal-actions settings-modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setShowSettings(false);
                  setShowLicenses(true);
                }}
              >
                {strings.licensesButton}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowSettings(false)}
              >
                {strings.close}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showLicenses ? (
        <div
          className="modal-backdrop no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="licenses-title"
          onClick={() => setShowLicenses(false)}
        >
          <div
            className="modal-card modal-licenses"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="licenses-title">{strings.licensesTitle}</h2>
            <p className="hint-text">© 2026 {strings.appName}</p>

            <div className="licenses-section">
              <h3>{strings.licensesModelsHeading}</h3>
              <ul className="licenses-list">
                <li>
                  <a
                    href="https://huggingface.co/onnx-community/whisper-base"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Whisper (base / tiny)
                  </a>
                  <span>OpenAI · onnx-community — Apache-2.0</span>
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
            </div>

            <div className="licenses-section">
              <h3>{strings.licensesLibrariesHeading}</h3>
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
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowLicenses(false)}
              >
                {strings.close}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
