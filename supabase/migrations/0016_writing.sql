-- StatXD OS — writing it down right: each business's own dictionary for the
-- spelling check, and note shortcuts (type ".pe" and a space for a normal exam).

create table public.dictionary_words (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  word text not null check (word ~ '^[[:alpha:]][[:alpha:]''’-]{0,39}$'),
  added_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (workspace_id, word)
);
alter table public.dictionary_words enable row level security;
create policy dictionary_words_read on public.dictionary_words for select to authenticated using (app.is_member(workspace_id));
create policy dictionary_words_add on public.dictionary_words for insert to authenticated with check (app.is_member(workspace_id));
create policy dictionary_words_delete on public.dictionary_words for delete to authenticated using (app.has_role(workspace_id, '{owner,manager}'));

create table public.snippets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  trigger text not null check (trigger ~ '^[a-z0-9]{1,20}$'),
  title text not null default '' check (length(title) <= 60),
  body text not null check (length(body) between 1 and 4000),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, trigger)
);
alter table public.snippets enable row level security;
create policy snippets_read on public.snippets for select to authenticated using (app.is_member(workspace_id));
create policy snippets_add on public.snippets for insert to authenticated with check (app.is_member(workspace_id));
create policy snippets_edit on public.snippets for update to authenticated using (created_by = auth.uid() or app.has_role(workspace_id, '{owner,manager}'))
  with check (app.is_member(workspace_id));
create policy snippets_delete on public.snippets for delete to authenticated using (created_by = auth.uid() or app.has_role(workspace_id, '{owner,manager}'));
create trigger audit after insert or update or delete on public.snippets for each row execute function app.audit();

-- A few shortcuts each demo comes with, in its own trade's words. ___ marks a blank to fill in;
-- the cursor lands on the first one.
create or replace function app.seed_snippets(ws uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare w public.workspaces;
begin
  select * into w from public.workspaces where id = ws;
  insert into public.snippets (workspace_id, trigger, title, body, created_by)
  select ws, x.t, x.title, x.body, null from (values
    ('clinic', 'pe', 'Normal exam', 'General: well appearing, no acute distress. HEENT: normocephalic, atraumatic; TMs clear; oropharynx without erythema or exudate. Neck: supple, no lymphadenopathy. Lungs: clear to auscultation bilaterally, no wheezes or crackles. Heart: regular rate and rhythm, no murmur. Abdomen: soft, nontender, nondistended.'),
    ('clinic', 'ros', 'Review of systems', 'Constitutional: no fever, chills or weight change. Respiratory: no cough or shortness of breath. Cardiovascular: no chest pain or palpitations. GI: no nausea, vomiting, diarrhea or abdominal pain. GU: no dysuria. Skin: no rash. All other systems reviewed and negative.'),
    ('clinic', 'uri', 'URI plan', 'Supportive care: fluids, rest, acetaminophen or ibuprofen as needed for fever or pain, saline nasal spray. Return or call if fever over 3 days, shortness of breath, or symptoms past 10 days.'),
    ('clinic', 'htn', 'Blood pressure follow-up', 'Blood pressure reviewed today. Continue current medication. Home readings twice daily for 2 weeks; bring the log. Low-sodium diet and 150 minutes of exercise a week discussed. Follow up in 3 months.'),
    ('contractor', 'walk', 'Job walk', 'Walked the job with the homeowner. Scope confirmed: ___. Access: ___. Materials on site: ___. Concerns raised: ___. Next step: ___.'),
    ('contractor', 'punch', 'Punch list item', 'Punch item: ___. Location: ___. Who fixes it: ___. Due: ___.'),
    ('oil_gas', 'pull', 'Rod pull report', 'Rigged up pulling unit. Pulled rods and pump. Found: ___. Replaced: ___. Ran pump and rods back in, spaced out, hung well on. Tested pump action good. Rigged down.'),
    ('oil_gas', 'swab', 'Swab report', 'Rigged up and swabbed. Fluid level found at ___ ft. Recovered ___ bbl, oil cut ___%. Final fluid level ___ ft. Left well shut in.'),
    ('wellness', 'intake', 'New member intake', 'Goals: ___. Injuries or limits: ___. Experience: ___. Schedule: ___. Plan: ___.'),
    ('restaurant', 'eod', 'End of day', 'Sales: ___. 86ed: ___. Waste: ___. Needs ordering: ___. Equipment issues: ___.')
  ) as x(industry, t, title, body)
  where x.industry = w.industry::text;
end $$;
