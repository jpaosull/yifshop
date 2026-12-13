"use client";
// Cloudflare Turnstile widget. Renders nothing when no site key is configured (local development).
// The script is inserted by Next's nonce-bearing runtime, so 'strict-dynamic' in the CSP allows it.
import Script from "next/script";
import { useEffect, useRef } from "react";

type TurnstileApi = {
  render: (
    el: HTMLElement,
    opts: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void; action?: string },
  ) => string;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    __shopTurnstileReady?: () => void;
    /** Widgets waiting for the script: a page can have more than one (the footer newsletter and a form). */
    __shopTurnstileWaiting?: (() => void)[];
  }
}

export function TurnstileWidget(props: {
  siteKey: string | null;
  onToken: (token: string | null) => void;
  action?: string;
  /** Also write the token into a hidden input with this name, for plain <form> posts. */
  inputName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { siteKey, onToken, action } = props;

  useEffect(() => {
    if (!siteKey) return;
    let id: string | null = null;
    const mount = () => {
      if (!box.current || !window.turnstile || id) return;
      id = window.turnstile.render(box.current, {
        sitekey: siteKey,
        action,
        callback: (t) => {
          if (input.current) input.current.value = t;
          onToken(t);
        },
        "expired-callback": () => {
          if (input.current) input.current.value = "";
          onToken(null);
        },
      });
    };
    if (window.turnstile) mount();
    else {
      window.__shopTurnstileWaiting ??= [];
      window.__shopTurnstileWaiting.push(mount);
      window.__shopTurnstileReady = () => {
        for (const run of window.__shopTurnstileWaiting?.splice(0) ?? []) run();
      };
    }
    return () => {
      const waiting = window.__shopTurnstileWaiting;
      if (waiting?.includes(mount)) waiting.splice(waiting.indexOf(mount), 1);
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey, onToken, action]);

  if (!siteKey) return null;
  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__shopTurnstileReady"
        strategy="afterInteractive"
      />
      <div ref={box} className="my-3" />
      {props.inputName ? <input ref={input} type="hidden" name={props.inputName} /> : null}
    </>
  );
}
