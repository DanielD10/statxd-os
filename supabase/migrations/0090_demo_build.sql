-- StatXD OS — build the four demo businesses. Last, so every module's
-- tables exist and each demo is seeded with all of them.

select app.make_demo('clinic', 'Larkspur Family Medicine', 'larkspur-clinic', 'demo.clinic@example.com',
                     '[null,[480,1020],[480,1020],[480,1020],[480,1020],[480,1020],[540,720]]', '2105550144');
select app.make_demo('restaurant', 'Copper Kettle Coffee', 'copper-kettle', 'demo.restaurant@example.com',
                     '[[420,780],null,[390,780],[390,780],[390,780],[390,780],[420,780]]', '2105550161');
select app.make_demo('contractor', 'Caliche Roofing & Remodel', 'caliche-roofing', 'demo.contractor@example.com',
                     '[null,[480,1020],[480,1020],[480,1020],[480,1020],[480,1020],[480,780]]', '2105550182');
select app.make_demo('wellness', 'Ironwood Fitness & Massage', 'ironwood-fitness', 'demo.wellness@example.com',
                     '[[480,840],[300,1260],[300,1260],[300,1260],[300,1260],[300,1260],[420,1080]]', '2105550152');

select app.top_up_demos();

-- The engine room stays shut, demo machinery included.
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.is_member(uuid), app.has_role(uuid, public.member_role[]), app.role_in(uuid), app.is_platform_admin() to authenticated;
