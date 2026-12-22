import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FormBuilder } from "@/components/form-builder";
import { saveTemplate } from "@/lib/act/forms";
import { LEADS } from "@/lib/act/run";
import type { FormField } from "@/lib/forms";
import { has } from "@/lib/industry";
import { loadWorkspace, requireRole } from "@/lib/workspace";

export const metadata: Metadata = { title: "Form" };

export default async function FormTemplate({ params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws: slug, id } = await params;
  const ctx = await loadWorkspace(slug);
  requireRole(ctx, LEADS);
  const { supabase, ws } = ctx;
  const base = `/w/${ws.slug}`;
  const isNew = id === "new";
  const { data: t } = isNew ? { data: null } : await supabase.from("form_templates").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!isNew && !t) notFound();

  return (
    <>
      <div className="head">
        <div>
          <Link className="back" href={`${base}/settings/forms`}>
            Forms
          </Link>
          <h1>{t ? t.name : "New form"}</h1>
          <p className="lede">
            {t
              ? "Changes apply to forms sent from now on. Anything already sent or signed keeps the version it went out with."
              : "Name it, add the questions, and write what signing it means."}
          </p>
        </div>
      </div>
      <section className="section narrow">
        <FormBuilder
          action={saveTemplate.bind(null, slug, t?.id ?? null)}
          canAutoSend={has(ws.industry, "schedule")}
          start={
            t
              ? {
                  name: t.name,
                  kind: t.kind,
                  intro: t.intro,
                  body: t.body,
                  fields: (t.fields ?? []) as FormField[],
                  needs_signature: t.needs_signature,
                  auto_send: t.auto_send,
                  active: t.active,
                }
              : null
          }
        />
      </section>
    </>
  );
}
