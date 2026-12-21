-- StatXD OS — build the five demo businesses. Last, so every module's
-- tables exist and each demo is seeded with all of them.

select app.make_demo('clinic', 'Larkspur Family Medicine', 'larkspur-clinic', 'demo.clinic@example.com',
                     '[null,[480,1020],[480,1020],[480,1020],[480,1020],[480,1020],[540,720]]', '2105550144', '4800 Fredericksburg Rd, Suite 210, San Antonio, TX 78229');
select app.make_demo('restaurant', 'Copper Kettle Coffee', 'copper-kettle', 'demo.restaurant@example.com',
                     '[[420,780],null,[390,780],[390,780],[390,780],[390,780],[420,780]]', '2105550161', '1214 S Flores St, San Antonio, TX 78204');
select app.make_demo('contractor', 'Caliche Roofing & Remodel', 'caliche-roofing', 'demo.contractor@example.com',
                     '[null,[480,1020],[480,1020],[480,1020],[480,1020],[480,1020],[480,780]]', '2105550182', '7400 Culebra Rd, Suite 4, San Antonio, TX 78251');
select app.make_demo('wellness', 'Ironwood Fitness & Massage', 'ironwood-fitness', 'demo.wellness@example.com',
                     '[[480,840],[300,1260],[300,1260],[300,1260],[300,1260],[300,1260],[420,1080]]', '2105550152', '2600 N Loop 1604 W, Suite 120, San Antonio, TX 78248');
select app.make_demo('oil_gas', 'Escondido Draw Energy', 'escondido-draw', 'demo.oilgas@example.com',
                     '[[360,1080],[360,1080],[360,1080],[360,1080],[360,1080],[360,1080],[360,1080]]', '8305550175', '210 E Calvert Ave, Karnes City, TX 78118');

select app.top_up_demos();

-- The engine room stays shut, demo machinery included.
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.is_member(uuid), app.has_role(uuid, public.member_role[]), app.role_in(uuid), app.is_platform_admin(), app.own_stub(uuid, uuid), app.baa(text) to authenticated;
