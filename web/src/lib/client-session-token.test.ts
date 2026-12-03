import { expect, test } from "bun:test";
import { signClientSession, verifyClientSession } from "./client-session-token";

const id = "0f0e0d0c-0b0a-4948-8476-21143210fedc";
const secret = "local-test-signing-key";
const now = 1795810000000;

test("client identity requires an unexpired server signature, not a member UUID", () => {
	const token = signClientSession(id, secret, now);
	expect(verifyClientSession(token, secret, now)).toBe(id);
	expect(verifyClientSession(id, secret, now)).toBeNull();
	expect(verifyClientSession(undefined, secret, now)).toBeNull();
	expect(verifyClientSession(token, "wrong-key", now)).toBeNull();
	expect(verifyClientSession(token, "", now)).toBeNull();
	expect(verifyClientSession(token.replace(id, "0f0e0d0c-0b0a-4948-8476-21143210fedd"), secret, now)).toBeNull();
	expect(verifyClientSession(token, secret, now + 7 * 86400000)).toBeNull();
	expect(verifyClientSession(`${token}.extra`, secret, now)).toBeNull();
	expect(verifyClientSession(token.slice(0, -1), secret, now)).toBeNull();
	expect(() => signClientSession(id, "", now)).toThrow();
});
