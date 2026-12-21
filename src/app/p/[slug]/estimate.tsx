"use client";

import { useState, useTransition } from "react";
import { askEstimate } from "@/lib/act/front";
import { phone as formatPhone } from "@/lib/format";

const KINDS = ["Roof repair", "Roof replacement", "Storm damage", "Kitchen remodel", "Bathroom remodel", "Siding", "Gutters", "Something else"];
const SERVICE = ["Not cooling", "Not heating", "Leak", "No hot water", "Clogged drain", "Electrical problem", "Maintenance visit", "Something else"];

export function EstimateRequest({ slug, kinds, phone, service = false }: { slug: string; kinds: string[]; phone: string | null; service?: boolean }) {
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [saving, start] = useTransition();
  const options = [...new Set([...kinds, ...(service ? SERVICE : KINDS)])];

  if (done) {
    return (
      <section className="front-done" aria-live="polite">
        <h2>Got it</h2>
        <p className="big">{done}</p>
        {phone ? (
          <p>
            In a hurry? Call <a href={`tel:${phone}`}>{formatPhone(phone)}</a>.
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <form
      className="front-flow"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        setError("");
        start(async () => {
          const r = await askEstimate(slug, fd);
          if (r?.ok) setDone(r.ok);
          else setError(r?.error ?? "That didn't go through.");
        });
      }}
    >
      <fieldset className="step">
        <legend>
          <span className="n">1</span> The job
        </legend>
        <div className="grid-2">
          <label className="field">
            What kind of work
            <select name="kind" defaultValue={options[0]}>
              {options.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label className="field">
            When you&rsquo;d like it done
            <select name="when" defaultValue="In the next month">
              <option>As soon as possible</option>
              <option>In the next month</option>
              <option>In the next few months</option>
              <option>Just getting prices</option>
            </select>
          </label>
        </div>
        <label className="field">
          Address of the job
          <input name="address" required autoComplete="street-address" />
        </label>
        <label className="field">
          What&rsquo;s going on
          <textarea name="details" rows={4} required maxLength={1000} placeholder="Shingles blew off the back slope in last week's storm. A little water in the garage." />
        </label>
      </fieldset>
      <fieldset className="step">
        <legend>
          <span className="n">2</span> How to reach you
        </legend>
        <div className="grid-2">
          <label className="field">
            First name
            <input name="first_name" required autoComplete="given-name" />
          </label>
          <label className="field">
            Last name
            <input name="last_name" required autoComplete="family-name" />
          </label>
        </div>
        <div className="grid-2">
          <label className="field">
            Mobile phone
            <input name="phone" type="tel" required autoComplete="tel" inputMode="tel" />
          </label>
          <label className="field">
            Email, optional
            <input name="email" type="email" autoComplete="email" />
          </label>
        </div>
        <label className="trap" aria-hidden="true">
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
        {error ? (
          <p className="status error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-foot">
          <button className="btn" disabled={saving} aria-busy={saving}>
            {saving ? "Sending…" : service ? "Ask for a service call" : "Ask for an estimate"}
          </button>
        </div>
        <p className="small quiet">{service ? "We'll call to set a time. If water or gas is leaking now, call us instead." : "Estimates are free. We'll call to set a time to come look."}</p>
      </fieldset>
    </form>
  );
}
