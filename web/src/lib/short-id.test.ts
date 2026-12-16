// Pure-layer checks for the short-id back-compat boundary (test env points
// DATABASE_URL at a dummy host — the db paths are covered by live curl/browser
// verification per the ISS-233 plan).
import { test, expect } from "bun:test";
import { looksLikeUuid, SHORT_ID_LEN } from "./short-id";
import { randomKey } from "./short-links";

const UUID = "3f1c9a6e-8b2d-4c5a-9e1f-7a2b3c4d5e6f";

test("raw uuids pass through — old links keep working forever", () => {
	expect(looksLikeUuid(UUID)).toBe(true);
	expect(looksLikeUuid(UUID.toUpperCase())).toBe(true);
	expect(looksLikeUuid(` ${UUID} `)).toBe(true); // route params can carry stray space
});

test("short ids, garbage, and empty are not uuids → resolver maps/404s them", () => {
	expect(looksLikeUuid("nPtcqaU3mZxQ")).toBe(false);
	expect(looksLikeUuid("3f1c9a6e-8b2d-4c5a-9e1f-7a2b3c4d5e6")).toBe(false); // truncated
	expect(looksLikeUuid("")).toBe(false);
	expect(looksLikeUuid(undefined)).toBe(false);
	expect(looksLikeUuid(null)).toBe(false);
});

test("short id spec: 12 chars, same unambiguous alphabet as share tokens", () => {
	expect(SHORT_ID_LEN).toBe(12);
	const key = randomKey(SHORT_ID_LEN);
	expect(key.length).toBe(SHORT_ID_LEN);
	expect(/^[23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ]+$/.test(key)).toBe(true);
	// lookalikes (0 O 1 l I i o) exist in raw uuids, never in generated keys
	for (let i = 0; i < 50; i++) expect(/[0O1lIio]/.test(randomKey(SHORT_ID_LEN))).toBe(false);
});
