import { createHmac, timingSafeEqual } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const signature = (body: string, secret: string) => createHmac("sha256", secret).update(`basalt-client-session:${body}`).digest("hex");

export function signClientSession(memberId: string, secret: string, now = Date.now()): string {
	if (!secret || !UUID.test(memberId)) throw new Error("Client session signing is not configured.");
	const body = `${memberId}.${now + 7 * 86400000}`;
	return `${body}.${signature(body, secret)}`;
}

export function verifyClientSession(token: string | undefined, secret: string, now = Date.now()): string | null {
	if (!token || !secret) return null;
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [id, expires, sig] = parts;
	if (!UUID.test(id) || !/^\d+$/.test(expires) || Number(expires) <= now || !/^[0-9a-f]{64}$/.test(sig)) return null;
	return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(signature(`${id}.${expires}`, secret), "hex")) ? id : null;
}
