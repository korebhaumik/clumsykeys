const resultParameters = [
	"code", "error", "error_code", "error_description", "token_hash", "access_token", "refresh_token",
	"provider_token", "provider_refresh_token",
];

export function readAuthCallback(url: URL) {
	const query = url.searchParams;
	const fragment = new URLSearchParams(url.hash.slice(1));
	const action = query.get("auth_action");
	const hasAuthFragment = !url.hash.startsWith("#/") && resultParameters.some(key => fragment.has(key));
	if (action !== "confirm" && action !== "recovery" && !hasAuthFragment && !resultParameters.some(key => query.has(key))) return null;

	const get = (key: string) => query.get(key) ?? (hasAuthFragment ? fragment.get(key) : null);
	return {
		code: query.get("code"),
		errorCode: get("error_code") || get("error") || (get("error_description") === null ? null : ""),
		recovering: action === "recovery",
	};
}

export function clearAuthCallback(url: URL) {
	for (const key of [...resultParameters, "auth_action", "sb_flow_id", "type", "expires_at", "expires_in", "token_type"]) {
		url.searchParams.delete(key);
	}
	url.hash = "/account";
}

export function authCallbackFailure(errorCode: string | null, recovering: boolean) {
	if (recovering) return {
		error: "This password reset link could not be used. Request a new link and open it in the same browser.",
		canResendConfirmation: false,
	};
	if (errorCode === "access_denied") return {
		error: "Sign-in wasn't completed. Please try again or continue with email.",
		canResendConfirmation: false,
	};

	const nextStep = "If you already confirmed your email, sign in with your password. Otherwise, request a new confirmation email.";
	switch (errorCode) {
		case "pkce_code_verifier_not_found":
		case "bad_code_verifier":
			return { error: `Automatic sign-in needs the browser and site where you started. ${nextStep}`, canResendConfirmation: true };
		case "otp_expired":
		case "flow_state_expired":
		case "flow_state_not_found":
			return { error: `This link expired or was already used. ${nextStep}`, canResendConfirmation: true };
		default:
			return { error: `This account link could not be completed. ${nextStep}`, canResendConfirmation: true };
	}
}
