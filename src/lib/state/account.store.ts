import { isAuthError, type Session } from "@supabase/supabase-js";
import { writable } from "svelte/store";
import { authCallbackFailure, clearAuthCallback, readAuthCallback } from "../features/auth/auth-callback";
import { supabase, supabaseConfigError } from "../services/supabase";

export const account = writable<{
	session: Session | null; ready: boolean; recovering: boolean; error: string; canResendConfirmation: boolean;
}>({
	session: null, ready: !supabase, recovering: false, error: supabaseConfigError, canResendConfirmation: false,
});

export function authRedirect(recovery = false) {
	const url = new URL(window.location.href);
	url.hash = ""; url.search = recovery ? "?auth_action=recovery" : "?auth_action=confirm";
	return url.href;
}

export async function initializeAccount() {
	const url = new URL(window.location.href);
	const callback = readAuthCallback(url);
	const cleanCallback = () => {
		clearAuthCallback(url);
		window.history.replaceState(window.history.state, "", url);
	};
	if (!supabase) {
		if (callback) cleanCallback();
		return () => {};
	}
	let active = true;
	const client = supabase;
	const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
		if (!active) return;
		account.update(state => ({ ...state, session, ready: true,
			recovering: event === "PASSWORD_RECOVERY" || (event !== "SIGNED_OUT" && state.recovering),
			...(session || event === "SIGNED_OUT" ? { error: "", canResendConfirmation: false } : {}) }));
	});
	try {
		if (callback?.code && callback.errorCode === null) {
			const { data, error } = await client.auth.exchangeCodeForSession(callback.code);
			if (error) throw error;
			if (active) account.set({ session: data.session, ready: true, recovering: callback.recovering, error: "", canResendConfirmation: false });
		} else if (callback) {
			const failure = authCallbackFailure(callback.errorCode, callback.recovering);
			if (active) account.update(state => ({ ...state, ...failure, ready: true }));
		} else {
			const { data, error } = await client.auth.getSession();
			if (error) throw error;
			if (active) account.update(state => ({ ...state, session: data.session, ready: true }));
		}
	} catch (cause) {
		const failure = callback
			? authCallbackFailure(isAuthError(cause) ? cause.code ?? null : null, callback.recovering)
			: { error: "Could not restore your account. Please sign in again.", canResendConfirmation: false };
		if (active) account.update(state => ({ ...state, ...failure, ready: true }));
	} finally {
		if (callback) cleanCallback();
	}
	return () => { active = false; subscription.unsubscribe(); };
}
