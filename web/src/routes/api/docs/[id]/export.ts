import type { APIEvent } from "filesystem-routing/api";
import { isAdminSession } from "~/lib/admin-session";
import { getDoc } from "~/lib/docs";
import { renderDocx, renderPdf } from "~/lib/doc-export";
import { mentionTitles } from "~/lib/mention-render";

/** Doc export — admin-session guarded.
 *  GET /api/docs/:id/export?format=docx|pdf → file download.
 *  Markdown tables become real tables; `<!-- pagebreak -->` becomes a real
 *  page break in both formats. */
export const GET = async (event: APIEvent) => {
	if (!(await isAdminSession())) return new Response("Unauthorized", { status: 401 });
	const format = new URL(event.request.url).searchParams.get("format") ?? "";
	const doc = await getDoc(event.params!.id);
	if (!doc) return new Response("Not found", { status: 404 });
	const name = (doc.title || "doc").replace(/[^\w-]+/g, "-");
	// mentions degrade to plain @Title in file exports (no hover cards on paper)
	const md = await mentionTitles(doc.markdown);

	if (format === "docx") {
		const buf = await renderDocx(doc.title, md);
		return new Response(buf, {
			headers: {
				"Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
				"Content-Disposition": `attachment; filename="${name}.docx"`,
			},
		});
	}
	if (format === "pdf") {
		const buf = await renderPdf(doc.title, md);
		return new Response(buf, {
			headers: {
				"Content-Type": "application/pdf",
				"Content-Disposition": `attachment; filename="${name}.pdf"`,
			},
		});
	}
	return new Response("Bad format — use docx or pdf", { status: 400 });
};
