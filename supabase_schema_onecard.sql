-- =====================================================================
-- 원카드 — Supabase 스키마
--
-- 사용법
--   1) 언데드 마피아용 undead_admin 테이블(방 생성 인증키 createKey)이 이미 있어야 합니다.
--   2) 이 파일 전체를 SQL Editor 에 붙여 넣고 Run 합니다. (여러 번 실행해도 안전합니다.)
--   3) 게임 파일은 onecard/index.html 입니다. (접속 정보는 ../minus/config.js 를 사용)
--
-- 구조
--   onecard_rooms   : 모두에게 보이는 정보 (닉네임, 손패 장수, 바닥 카드, 차례 ...)
--   onecard_secrets : 서버만 보는 정보 (손패, 카드 더미, 플레이어 키) — 클라이언트는 읽을 수 없음
--   클라이언트는 테이블에 직접 쓰지 못하고 oc_* 함수로만 요청합니다.
--
-- 카드 표기 : 색(R 빨강, Y 노랑, G 초록, B 파랑) + 종류(1~9, A 공격+2, J 점프, U 유턴), W0 = 무지개
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------
create table if not exists public.onecard_rooms (
  code        text primary key,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  version     bigint not null default 1
);

create table if not exists public.onecard_secrets (
  code  text primary key references public.onecard_rooms(code) on delete cascade,
  data  jsonb not null default '{}'::jsonb
);

alter table public.onecard_rooms enable row level security;
alter table public.onecard_secrets enable row level security;

revoke all on public.onecard_rooms from anon, authenticated;
grant select on public.onecard_rooms to anon, authenticated;
drop policy if exists onecard_rooms_read on public.onecard_rooms;
create policy onecard_rooms_read on public.onecard_rooms for select to anon, authenticated using (true);

revoke all on public.onecard_secrets from anon, authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'onecard_rooms') then
    alter publication supabase_realtime add table public.onecard_rooms;
  end if;
end $$;


-- ---------------------------------------------------------------------
-- 2. 도우미 함수
-- ---------------------------------------------------------------------
create or replace function public._oc_hash(k text) returns text
language sql immutable as $$ select encode(sha256(convert_to(coalesce(k, ''), 'UTF8')), 'hex') $$;

create or replace function public._oc_nowms() returns bigint
language sql volatile as $$ select (extract(epoch from clock_timestamp()) * 1000)::bigint $$;

create or replace function public._oc_err(msg text) returns void
language plpgsql as $$ begin raise exception '%', msg using errcode = 'UD001'; end $$;

create or replace function public._oc_cleanname(n text) returns text
language sql immutable as $$ select left(btrim(regexp_replace(coalesce(n, ''), '[<>&"''`\\]', '', 'g')), 20) $$;

create or replace function public._oc_seats(p_pub jsonb) returns text[]
language sql immutable as $$
  select coalesce(array(select t.x from jsonb_array_elements_text(coalesce(p_pub->'seats', '[]'::jsonb)) with ordinality t(x, i) order by t.i), '{}'::text[])
$$;

create or replace function public._oc_is_bot(p_pub jsonb, p_pid text) returns boolean
language sql immutable as $$ select coalesce((p_pub->'players'->p_pid->>'isBot')::boolean, false) $$;

-- 섞은 카드 100장 (배열의 앞쪽이 더미 맨 위)
create or replace function public._oc_new_deck() returns jsonb
language sql volatile as $$
  select jsonb_agg(c order by random()) from (
    select col || n::text as c from unnest(array['R','Y','G','B']) col, generate_series(1, 9) n, generate_series(1, 2) k
    union all
    select col || t from unnest(array['R','Y','G','B']) col, unnest(array['A','J','U']) t, generate_series(1, 2) k
    union all
    select 'W0' from generate_series(1, 4) k
  ) d
$$;

-- 지금 낼 수 있는 카드인가
create or replace function public._oc_playable(p_card text, p_top text, p_color text, p_attack int) returns boolean
language sql immutable as $$
  select case
    when p_attack > 0 then substr(p_card, 2) = 'A'                 -- 공격을 받는 중에는 공격 카드로만 방어
    when p_card = 'W0' then true
    when left(p_card, 1) = p_color then true
    when p_top <> 'W0' and substr(p_card, 2) = substr(p_top, 2) then true   -- 같은 숫자 · 같은 기능
    else false
  end
$$;

-- p_pid 에서 진행 방향으로 p_steps 칸 뒤의 사람
create or replace function public._oc_next(p_pub jsonb, p_pid text, p_steps int) returns text
language sql immutable as $$
  select s[1 + mod(mod(array_position(s, p_pid) - 1 + p_steps * coalesce((p_pub->>'dir')::int, 1), array_length(s, 1))
                   + array_length(s, 1), array_length(s, 1))]
    from (select public._oc_seats(p_pub) as s) t
$$;

-- 방 잠금 + 인증. 방이 없으면 P0002, 키가 틀리면 UD002, 방장이 아니면 UD003.
create or replace function public._oc_load(p_code text, p_pid text, p_key text, p_need_host boolean)
returns table(pub jsonb, sec jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select data into v_pub from public.onecard_rooms where code = p_code for update;
  if not found or v_pub = '{}'::jsonb then
    raise exception 'room_not_found' using errcode = 'P0002';
  end if;
  select data into v_sec from public.onecard_secrets where code = p_code;
  v_sec := coalesce(v_sec, '{}'::jsonb);
  if p_pid is null or p_key is null or length(p_key) < 16
     or (v_sec->'keys'->>p_pid) is distinct from public._oc_hash(p_key)
     or (v_pub->'players'->p_pid) is null then
    raise exception 'auth_failed' using errcode = 'UD002';
  end if;
  if p_need_host and (v_pub->>'hostId') is distinct from p_pid then
    raise exception 'host_only' using errcode = 'UD003';
  end if;
  return query select v_pub, v_sec;
end;
$$;

create or replace function public._oc_save(p_code text, p_pub jsonb, p_sec jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.onecard_secrets set data = p_sec where code = p_code;
  update public.onecard_rooms set data = p_pub, updated_at = now(), version = version + 1 where code = p_code;
end;
$$;


-- ---------------------------------------------------------------------
-- 3. 게임 진행 내부 함수
-- ---------------------------------------------------------------------

-- 마지막으로 일어난 일 (화면 안내용. 기록은 남기지 않는다)
create or replace function public._oc_event(p_pub jsonb, p_ev jsonb) returns jsonb
language sql immutable as $$
  select p_pub || jsonb_build_object('ev', p_ev || jsonb_build_object('seq', coalesce((p_pub->'ev'->>'seq')::bigint, 0) + 1))
$$;

-- 차례 넘기기. 봇은 잠깐 생각하고 움직이며, 원카드 상황이면 외칠 시간을 더 준다.
create or replace function public._oc_set_turn(p_pub jsonb, p_pid text) returns jsonb
language plpgsql volatile set search_path = public as $$
declare
  v_now bigint := public._oc_nowms();
  v_sec int := coalesce((p_pub->'settings'->>'turnSec')::int, 30);
  v_dl jsonb;
begin
  if public._oc_is_bot(p_pub, p_pid) then
    v_dl := to_jsonb(v_now + case when p_pub->>'oc' is not null then 4000 else 1600 end);
  elsif v_sec <= 0 then
    v_dl := 'null'::jsonb;
  else
    v_dl := to_jsonb(v_now + v_sec::bigint * 1000);
  end if;
  return p_pub || jsonb_build_object('turn', p_pid, 'deadline', v_dl);
end;
$$;

-- 더미에서 p_n 장 가져오기. 더미가 바닥나면 바닥 카드 1장만 남기고 다시 섞는다.
create or replace function public._oc_give(p_pub jsonb, p_sec jsonb, p_pid text, p_n int)
returns table(pub jsonb, sec jsonb, got int, shuffled boolean)
language plpgsql volatile set search_path = public as $$
declare
  v_deck jsonb := coalesce(p_sec->'deck', '[]'::jsonb);
  v_disc jsonb := coalesce(p_sec->'discard', '[]'::jsonb);
  v_hand jsonb := coalesce(p_sec->'hands'->p_pid, '[]'::jsonb);
  v_got int := 0; v_sh boolean := false;
begin
  while v_got < p_n loop
    if jsonb_array_length(v_deck) = 0 then
      exit when jsonb_array_length(v_disc) = 0;
      select jsonb_agg(x order by random()) into v_deck from jsonb_array_elements(v_disc) x;
      v_disc := '[]'::jsonb; v_sh := true;
    end if;
    v_hand := v_hand || jsonb_build_array(v_deck->0);
    v_deck := v_deck - 0;
    v_got := v_got + 1;
  end loop;
  return query select
    jsonb_set(p_pub, array['counts', p_pid], to_jsonb(jsonb_array_length(v_hand)), true)
      || jsonb_build_object('deckN', jsonb_array_length(v_deck)),
    jsonb_set(p_sec, array['hands', p_pid], v_hand, true) || jsonb_build_object('deck', v_deck, 'discard', v_disc),
    v_got, v_sh;
end;
$$;

-- 새 판: 7장씩 나누고 시작 카드(숫자 카드)를 펼친다.
create or replace function public._oc_deal(p_pub jsonb, p_sec jsonb)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_pub jsonb := p_pub;
  v_deck jsonb := public._oc_new_deck();
  v_seats text[] := public._oc_seats(p_pub);
  v_hands jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_hand jsonb;
  v_s text; v_top text; v_i int;
begin
  foreach v_s in array v_seats loop
    v_hand := '[]'::jsonb;
    for v_i in 1 .. 7 loop
      v_hand := v_hand || jsonb_build_array(v_deck->0);
      v_deck := v_deck - 0;
    end loop;
    v_hands := v_hands || jsonb_build_object(v_s, v_hand);
    v_counts := v_counts || jsonb_build_object(v_s, 7);
  end loop;
  loop
    v_top := v_deck->>0;
    v_deck := v_deck - 0;
    exit when substr(v_top, 2) ~ '^[1-9]$';
    v_deck := v_deck || to_jsonb(v_top);          -- 특수카드면 더미 맨 밑에 넣고 다시 펼친다
  end loop;
  v_pub := (v_pub - 'oc' - 'botAt' - 'winner' - 'ranking' - 'champion')
           || jsonb_build_object('state', 'PLAY', 'top', v_top, 'color', left(v_top, 1), 'attack', 0, 'dir', 1,
                                 'counts', v_counts, 'deckN', jsonb_array_length(v_deck));
  v_pub := public._oc_set_turn(v_pub, v_pub->>'starter');
  v_pub := public._oc_event(v_pub, jsonb_build_object('kind', 'deal', 'pid', v_pub->>'starter'));
  return query select v_pub,
    (p_sec - 'botOc') || jsonb_build_object('hands', v_hands, 'deck', v_deck, 'discard', '[]'::jsonb);
end;
$$;

-- 한 사람이 카드 1장만 남겼을 때, 봇이 언제 외치거나 잡아낼지 정해 둔다.
create or replace function public._oc_arm_bots(p_pub jsonb, p_sec jsonb)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_target text := p_pub->>'oc';
  v_s text; v_lv text; v_at int; v_best int; v_by text;
begin
  foreach v_s in array public._oc_seats(p_pub) loop
    continue when not public._oc_is_bot(p_pub, v_s);
    v_lv := coalesce(p_pub->'players'->v_s->>'level', 'normal');
    v_at := null;
    if v_s = v_target then                                   -- 본인이 "원카드!"
      if random() < (case v_lv when 'easy' then 0.7 when 'normal' then 0.9 else 1.0 end) then
        v_at := (case v_lv when 'easy' then 2600 when 'normal' then 1600 else 800 end) + floor(random() * 600)::int;
      end if;
    else                                                     -- 다른 봇이 "안 외쳤다!"
      if random() < (case v_lv when 'easy' then 0.35 when 'normal' then 0.65 else 0.9 end) then
        v_at := (case v_lv when 'easy' then 3300 when 'normal' then 2500 else 1800 end) + floor(random() * 500)::int;
      end if;
    end if;
    if v_at is not null and (v_best is null or v_at < v_best) then v_best := v_at; v_by := v_s; end if;
  end loop;
  if v_by is null then
    return query select p_pub - 'botAt', p_sec - 'botOc';
  else
    return query select p_pub || jsonb_build_object('botAt', public._oc_nowms() + v_best),
                        p_sec || jsonb_build_object('botOc', v_by);
  end if;
end;
$$;

-- 원카드 외치기(본인) / 안 외친 사람 잡기(다른 사람)
create or replace function public._oc_call(p_pub jsonb, p_sec jsonb, p_by text)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_pub jsonb := p_pub; v_sec jsonb := p_sec;
  v_target text := p_pub->>'oc';
  v_got int; v_sh boolean;
begin
  v_pub := v_pub - 'oc' - 'botAt';
  v_sec := v_sec - 'botOc';
  if p_by = v_target then
    v_pub := public._oc_event(v_pub, jsonb_build_object('kind', 'call', 'pid', p_by));
  else
    select g.pub, g.sec, g.got, g.shuffled into v_pub, v_sec, v_got, v_sh from public._oc_give(v_pub, v_sec, v_target, 2) g;
    v_pub := public._oc_event(v_pub, jsonb_build_object('kind', 'catch', 'pid', p_by, 'target', v_target, 'n', v_got, 'shuffled', v_sh));
  end if;
  if public._oc_is_bot(v_pub, v_pub->>'turn') then           -- 상황이 끝났으니 봇은 바로 이어서 진행
    v_pub := v_pub || jsonb_build_object('deadline', public._oc_nowms() + 1400);
  end if;
  return query select v_pub, v_sec;
end;
$$;

-- 판 종료 처리
create or replace function public._oc_win(p_pub jsonb, p_pid text) returns jsonb
language plpgsql volatile set search_path = public as $$
declare
  v_pub jsonb := p_pub;
  v_w int := coalesce((p_pub->'wins'->>p_pid)::int, 0) + 1;
  v_target int := coalesce((p_pub->'settings'->>'wins')::int, 1);
  v_rank jsonb;
begin
  v_pub := jsonb_set(v_pub, array['wins', p_pid], to_jsonb(v_w), true);
  v_pub := (v_pub - 'oc' - 'botAt') || jsonb_build_object('winner', p_pid, 'attack', 0, 'turn', null);
  -- 순위: 승수가 많은 순 → 마지막 판에 남은 카드가 적은 순
  select jsonb_agg(jsonb_build_object('pid', z.pid, 'name', z.name, 'wins', z.w, 'left', z.l, 'rank', z.rk) order by z.rk, z.pid)
    into v_rank
    from (select y.*, rank() over (order by y.w desc, y.l asc) as rk
            from (select s.pid, coalesce(v_pub->'players'->s.pid->>'name', '(나간 플레이어)') as name,
                         coalesce((v_pub->'wins'->>s.pid)::int, 0) as w,
                         coalesce((v_pub->'counts'->>s.pid)::int, 0) as l
                    from unnest(public._oc_seats(v_pub)) s(pid)) y) z;
  v_pub := v_pub || jsonb_build_object('ranking', v_rank);
  if v_w >= v_target then
    v_pub := v_pub || jsonb_build_object('state', 'ENDED', 'champion', p_pid, 'deadline', null);
  else
    v_pub := v_pub || jsonb_build_object('state', 'ROUND', 'deadline', public._oc_nowms() + 7000);
  end if;
  return v_pub;
end;
$$;

-- 카드 내기 (차례·카드 확인은 여기에서)
create or replace function public._oc_play(p_pub jsonb, p_sec jsonb, p_pid text, p_card text, p_color text)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_pub jsonb := p_pub; v_sec jsonb := p_sec;
  v_hand jsonb := coalesce(p_sec->'hands'->p_pid, '[]'::jsonb);
  v_idx int; v_left int; v_type text := substr(p_card, 2);
  v_attack int := coalesce((p_pub->>'attack')::int, 0);
  v_color text; v_steps int := 1;
begin
  select (t.i - 1)::int into v_idx from jsonb_array_elements_text(v_hand) with ordinality t(x, i) where t.x = p_card limit 1;
  if v_idx is null then perform public._oc_err('손에 없는 카드입니다.'); end if;
  if not public._oc_playable(p_card, v_pub->>'top', v_pub->>'color', v_attack) then
    perform public._oc_err(case when v_attack > 0 then '공격 카드(+2)로만 방어할 수 있습니다.' else '지금은 낼 수 없는 카드입니다.' end);
  end if;
  v_hand := v_hand - v_idx;
  v_left := jsonb_array_length(v_hand);

  if p_card = 'W0' then
    v_color := upper(coalesce(p_color, ''));
    if v_color not in ('R', 'Y', 'G', 'B') then
      if v_left > 0 then perform public._oc_err('색깔을 선택하세요.'); end if;
      v_color := v_pub->>'color';
    end if;
  else
    v_color := left(p_card, 1);
  end if;

  v_sec := jsonb_set(v_sec, array['hands', p_pid], v_hand, true);
  v_sec := v_sec || jsonb_build_object('discard', coalesce(v_sec->'discard', '[]'::jsonb) || to_jsonb(v_pub->>'top'));
  v_sec := v_sec - 'botOc';
  v_pub := v_pub - 'oc' - 'botAt';                             -- 다음 행동이 시작되면 원카드 확인은 끝
  v_pub := jsonb_set(v_pub, array['counts', p_pid], to_jsonb(v_left), true);
  v_pub := v_pub || jsonb_build_object('top', p_card, 'color', v_color);

  if v_type = 'A' then v_pub := v_pub || jsonb_build_object('attack', v_attack + 2);
  elsif v_type = 'J' then v_steps := 2;
  elsif v_type = 'U' then v_pub := v_pub || jsonb_build_object('dir', -coalesce((v_pub->>'dir')::int, 1));
  end if;

  v_pub := public._oc_event(v_pub, jsonb_build_object('kind', 'play', 'pid', p_pid, 'card', p_card, 'color', v_color));

  if v_left = 0 then
    return query select public._oc_win(v_pub, p_pid), v_sec; return;
  end if;

  if v_left = 1 then v_pub := v_pub || jsonb_build_object('oc', p_pid); end if;
  v_pub := public._oc_set_turn(v_pub, public._oc_next(v_pub, p_pid, v_steps));
  if v_left = 1 then
    select a.pub, a.sec into v_pub, v_sec from public._oc_arm_bots(v_pub, v_sec) a;
  end if;
  return query select v_pub, v_sec;
end;
$$;

-- 카드 가져오고 차례 마치기 (공격을 받는 중이면 누적된 장수만큼)
create or replace function public._oc_take(p_pub jsonb, p_sec jsonb, p_pid text, p_auto boolean)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_pub jsonb := p_pub; v_sec jsonb := p_sec;
  v_attack int := coalesce((p_pub->>'attack')::int, 0);
  v_got int; v_sh boolean;
begin
  v_pub := v_pub - 'oc' - 'botAt';
  v_sec := v_sec - 'botOc';
  select g.pub, g.sec, g.got, g.shuffled into v_pub, v_sec, v_got, v_sh
    from public._oc_give(v_pub, v_sec, p_pid, greatest(v_attack, 1)) g;
  v_pub := v_pub || jsonb_build_object('attack', 0);
  v_pub := public._oc_event(v_pub, jsonb_build_object('kind', 'draw', 'pid', p_pid, 'n', v_got,
             'attack', v_attack > 0, 'auto', p_auto, 'shuffled', v_sh));
  v_pub := public._oc_set_turn(v_pub, public._oc_next(v_pub, p_pid, 1));
  return query select v_pub, v_sec;
end;
$$;


-- ---------------------------------------------------------------------
-- 3-1. AI 봇 (쉬움 easy / 보통 normal / 어려움 hard)
--   자기 손패와 모두에게 공개된 정보(바닥 카드, 남은 장수)만 사용한다.
-- ---------------------------------------------------------------------
create or replace function public._oc_bot_move(p_pub jsonb, p_sec jsonb)
returns table(pub jsonb, sec jsonb)
language plpgsql volatile set search_path = public as $$
declare
  v_pid text := p_pub->>'turn';
  v_lv text := coalesce(p_pub->'players'->(p_pub->>'turn')->>'level', 'normal');
  v_hand text[] := array(select jsonb_array_elements_text(coalesce(p_sec->'hands'->(p_pub->>'turn'), '[]'::jsonb)));
  v_attack int := coalesce((p_pub->>'attack')::int, 0);
  v_card text; v_color text; v_pick text; v_score numeric; v_best numeric := -1e9;
  v_next_n int; v_prev_n int; v_type text; v_same int; v_len int;
begin
  v_len := coalesce(array_length(v_hand, 1), 0);
  v_next_n := coalesce((p_pub->'counts'->>public._oc_next(p_pub, v_pid, 1))::int, 7);
  v_prev_n := coalesce((p_pub->'counts'->>public._oc_next(p_pub, v_pid, -1))::int, 7);

  foreach v_card in array v_hand loop
    continue when not public._oc_playable(v_card, p_pub->>'top', p_pub->>'color', v_attack);
    v_type := substr(v_card, 2);
    if v_lv = 'easy' then
      v_score := random();
    else
      v_same := (select count(*) from unnest(v_hand) h where left(h, 1) = left(v_card, 1));
      v_score := case when v_card = 'W0' then -5 else v_same end;            -- 많이 든 색부터, 무지개는 아낀다
      if v_type in ('A', 'J') and v_next_n <= 3 then v_score := v_score + 6; end if;
      if v_lv = 'hard' then
        if v_type = 'U' and v_next_n <= 3 and v_prev_n > v_next_n then v_score := v_score + 5; end if;
        if v_type = 'A' and v_next_n > 3 and v_len > 3 then v_score := v_score - 1.5; end if;   -- 방어용으로 남긴다
        if v_type ~ '^[AJU]$' and v_len <= 3 then v_score := v_score + 1; end if;
        if v_card = 'W0' and (v_next_n <= 2 or v_len <= 2) then v_score := v_score + 6; end if;
      end if;
      v_score := v_score + random() * (case when v_lv = 'hard' then 0.2 else 1.5 end);
    end if;
    if v_score > v_best then v_best := v_score; v_pick := v_card; end if;
  end loop;

  -- 쉬움은 낼 수 있어도 가끔 그냥 가져간다
  if v_pick is null or (v_lv = 'easy' and v_len > 1 and v_attack = 0 and random() < 0.12) then
    return query select t.pub, t.sec from public._oc_take(p_pub, p_sec, v_pid, false) t; return;
  end if;

  if v_pick = 'W0' then
    if v_lv = 'easy' then
      v_color := (array['R','Y','G','B'])[1 + floor(random() * 4)::int];
    else
      select c into v_color from unnest(array['R','Y','G','B']) c
       order by (select count(*) from unnest(v_hand) h where left(h, 1) = c) desc, random() limit 1;
    end if;
  end if;
  return query select t.pub, t.sec from public._oc_play(p_pub, p_sec, v_pid, v_pick, v_color) t;
end;
$$;


-- ---------------------------------------------------------------------
-- 4. 방 생성 / 입장 / 조회 / 삭제 / 봇 / 강퇴 / 설정
-- ---------------------------------------------------------------------
create or replace function public.oc_create(p_code text, p_create_hash text, p_pid text, p_key text, p_name text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  stored text; n int;
  v_name text := public._oc_cleanname(p_name);
begin
  if p_code is null or p_code !~ '^[A-Za-z0-9]{3,12}$' then
    raise exception 'invalid_room_code' using errcode = '22023';
  end if;
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_]{3,40}$' or p_key is null or length(p_key) < 16 then
    raise exception 'invalid_player' using errcode = '22023';
  end if;
  if v_name = '' then perform public._oc_err('닉네임을 입력해 주세요.'); end if;

  select value into stored from public.undead_admin where key = 'createKey';
  if stored is null then raise exception 'create_key_not_set' using errcode = 'UD004'; end if;
  if stored is distinct from p_create_hash then raise exception 'bad_create_key' using errcode = 'UD005'; end if;

  insert into public.onecard_rooms as r (code, data, updated_at, version)
  values (p_code, jsonb_build_object(
            'hostId', p_pid, 'state', 'LOBBY',
            'settings', jsonb_build_object('turnSec', 30, 'wins', 1),
            'players', jsonb_build_object(p_pid, jsonb_build_object('name', v_name, 'isHost', true))),
          now(), 1)
  on conflict (code) do update
    set data = excluded.data, updated_at = now(), version = r.version + 1
    where r.data = '{}'::jsonb;
  get diagnostics n = row_count;
  if n = 0 then return false; end if;

  insert into public.onecard_secrets (code, data)
  values (p_code, jsonb_build_object('keys', jsonb_build_object(p_pid, public._oc_hash(p_key))))
  on conflict (code) do update set data = excluded.data;
  return true;
end;
$$;

create or replace function public.oc_join(p_code text, p_pid text, p_key text, p_name text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
  v_name text := public._oc_cleanname(p_name);
begin
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_]{3,40}$' or p_key is null or length(p_key) < 16 then
    raise exception 'invalid_player' using errcode = '22023';
  end if;
  if v_name = '' then perform public._oc_err('닉네임을 입력해 주세요.'); end if;

  select data into v_pub from public.onecard_rooms where code = p_code for update;
  if not found or v_pub = '{}'::jsonb then raise exception 'room_not_found' using errcode = 'P0002'; end if;
  select data into v_sec from public.onecard_secrets where code = p_code;
  v_sec := coalesce(v_sec, '{}'::jsonb);

  if (v_sec->'keys'->>p_pid) is not null then
    if (v_sec->'keys'->>p_pid) is distinct from public._oc_hash(p_key) then
      raise exception 'auth_failed' using errcode = 'UD002';
    end if;
  else
    v_sec := jsonb_set(v_sec, array['keys', p_pid], to_jsonb(public._oc_hash(p_key)), true);
  end if;

  if (v_pub->'players'->p_pid) is null then
    v_pub := jsonb_set(v_pub, array['players', p_pid],
               jsonb_build_object('name', v_name, 'isHost', (v_pub->>'hostId') = p_pid), true);
  else
    v_pub := jsonb_set(v_pub, array['players', p_pid, 'name'], to_jsonb(v_name), true);
  end if;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

-- 내가 볼 수 있는 방 상태. 방이 없으면 null. 반환: { version, now, pub, me? }  (손패는 본인에게만)
create or replace function public.oc_view(p_code text, p_pid text, p_key text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.onecard_rooms%rowtype;
  v_sec jsonb; v jsonb;
begin
  select * into r from public.onecard_rooms where code = p_code;
  if not found or r.data = '{}'::jsonb then return null; end if;
  v := jsonb_build_object('version', r.version, 'now', public._oc_nowms(), 'pub', r.data);

  select data into v_sec from public.onecard_secrets where code = p_code;
  v_sec := coalesce(v_sec, '{}'::jsonb);
  if p_pid is null or p_key is null or length(p_key) < 16
     or (v_sec->'keys'->>p_pid) is distinct from public._oc_hash(p_key)
     or (r.data->'players'->p_pid) is null then
    return v;
  end if;
  return v || jsonb_build_object('me', jsonb_build_object('hand', coalesce(v_sec->'hands'->p_pid, '[]'::jsonb)));
end;
$$;

create or replace function public.oc_delete(p_code text, p_pid text, p_key text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform 1 from public._oc_load(p_code, p_pid, p_key, true);
  delete from public.onecard_rooms where code = p_code;
end;
$$;

create or replace function public.oc_add_bot(p_code text, p_pid text, p_key text, p_level text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb; v_name text; v_bid text;
  v_names text[] := array['타짜','밑장빼기','원카드장인','손은눈보다','패돌이','셔플왕','조커없음','한장남음','눈치백단','카드요정','뒤집개','포커페이스'];
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, true) l;
  if v_pub->>'state' <> 'LOBBY' then perform public._oc_err('봇은 대기실에서만 추가할 수 있습니다.'); end if;
  if p_level is null or p_level not in ('easy', 'normal', 'hard') then raise exception 'invalid_level' using errcode = '22023'; end if;
  if (select count(*) from jsonb_object_keys(v_pub->'players')) >= 10 then
    perform public._oc_err('최대 10명까지 플레이할 수 있습니다.');
  end if;
  select '🤖 ' || n into v_name from unnest(v_names) n
   where not exists (select 1 from jsonb_each(v_pub->'players') e where e.value->>'name' = '🤖 ' || n)
   order by random() limit 1;
  if v_name is null then v_name := '🤖 봇' || (1 + floor(random() * 99))::int; end if;
  v_bid := 'bot_' || substr(md5(random()::text || clock_timestamp()::text), 1, 10);
  v_pub := jsonb_set(v_pub, array['players', v_bid],
             jsonb_build_object('name', v_name, 'isHost', false, 'isBot', true, 'level', p_level), true);
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

create or replace function public.oc_kick(p_code text, p_pid text, p_key text, p_target text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, true) l;
  if p_target is null or p_target = p_pid then return; end if;
  if v_pub->>'state' <> 'LOBBY' then
    perform public._oc_err('게임 중에는 강퇴할 수 없습니다. 강제 재시작으로 대기실에 간 뒤 강퇴해 주세요.');
  end if;
  v_pub := v_pub #- array['players', p_target];
  v_sec := v_sec #- array['keys', p_target];
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

-- 설정: turnSec(차례 제한 시간, 0 = 무제한), wins(최종 승리에 필요한 승수)
create or replace function public.oc_set_option(p_code text, p_pid text, p_key text, p_opt text, p_val jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb; v_n int;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, true) l;
  if v_pub->>'state' <> 'LOBBY' then return; end if;
  v_n := coalesce((p_val #>> '{}')::int, -1);
  if not ((p_opt = 'turnSec' and v_n in (0, 10, 20, 30, 60)) or (p_opt = 'wins' and v_n in (1, 2, 3, 5))) then
    raise exception 'invalid_value' using errcode = '22023';
  end if;
  v_pub := jsonb_set(v_pub, array['settings', p_opt], to_jsonb(v_n), true);
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;


-- ---------------------------------------------------------------------
-- 5. 게임 진행 함수
-- ---------------------------------------------------------------------
create or replace function public.oc_start(p_code text, p_pid text, p_key text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb; v_seats text[]; v_n int;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, true) l;
  if v_pub->>'state' <> 'LOBBY' then return; end if;
  v_seats := array(select key from jsonb_each(v_pub->'players') order by random());
  v_n := coalesce(array_length(v_seats, 1), 0);
  if v_n < 2 then perform public._oc_err('최소 2명이 있어야 시작할 수 있습니다.'); end if;
  if v_n > 10 then perform public._oc_err('최대 10명까지 플레이할 수 있습니다. (현재 ' || v_n || '명)'); end if;
  v_pub := v_pub || jsonb_build_object('seats', to_jsonb(v_seats), 'wins', '{}'::jsonb, 'round', 1,
                                       'starter', v_seats[1 + floor(random() * v_n)::int]);
  select d.pub, d.sec into v_pub, v_sec from public._oc_deal(v_pub, v_sec) d;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

create or replace function public.oc_play(p_code text, p_pid text, p_key text, p_card text, p_color text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, false) l;
  if v_pub->>'state' <> 'PLAY' then return; end if;
  if (v_pub->>'turn') is distinct from p_pid then perform public._oc_err('지금은 당신의 차례가 아닙니다.'); end if;
  select t.pub, t.sec into v_pub, v_sec from public._oc_play(v_pub, v_sec, p_pid, p_card, p_color) t;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

create or replace function public.oc_draw(p_code text, p_pid text, p_key text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, false) l;
  if v_pub->>'state' <> 'PLAY' then return; end if;
  if (v_pub->>'turn') is distinct from p_pid then perform public._oc_err('지금은 당신의 차례가 아닙니다.'); end if;
  select t.pub, t.sec into v_pub, v_sec from public._oc_take(v_pub, v_sec, p_pid, false) t;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

-- "원카드!" 또는 "안 외쳤다!". p_target 이 이미 지나간 상황이면 아무 일도 하지 않는다.
create or replace function public.oc_call(p_code text, p_pid text, p_key text, p_target text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, false) l;
  if v_pub->>'state' <> 'PLAY' or (v_pub->>'oc') is distinct from p_target or p_target is null then return; end if;
  if not (p_pid = any(public._oc_seats(v_pub))) then return; end if;
  select c.pub, c.sec into v_pub, v_sec from public._oc_call(v_pub, v_sec, p_pid) c;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

-- 시간 처리 (아무 참가자나 호출 가능, 서버가 실제로 시간이 지났는지 확인)
-- p_force = true 는 방장의 '강제 진행'
create or replace function public.oc_tick(p_code text, p_pid text, p_key text, p_force boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
  v_force boolean := coalesce(p_force, false);
  v_now bigint := public._oc_nowms();
  v_dl bigint; v_turn text;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, v_force) l;
  v_dl := nullif(v_pub->>'deadline', '')::bigint;

  -- 봇의 "원카드!" / "안 외쳤다!"
  if not v_force and v_pub->>'state' = 'PLAY' and v_pub->>'oc' is not null
     and (v_pub->>'botAt')::bigint <= v_now and v_sec->>'botOc' is not null then
    select c.pub, c.sec into v_pub, v_sec from public._oc_call(v_pub, v_sec, v_sec->>'botOc') c;
    perform public._oc_save(p_code, v_pub, v_sec);
    return;
  end if;

  if not v_force and (v_dl is null or v_now < v_dl) then return; end if;

  if v_pub->>'state' = 'ROUND' then
    v_pub := v_pub || jsonb_build_object('round', coalesce((v_pub->>'round')::int, 1) + 1,
                                         'starter', public._oc_next(v_pub || '{"dir":1}'::jsonb, v_pub->>'starter', 1));
    select d.pub, d.sec into v_pub, v_sec from public._oc_deal(v_pub, v_sec) d;
  elsif v_pub->>'state' = 'PLAY' then
    v_turn := v_pub->>'turn';
    if public._oc_is_bot(v_pub, v_turn) then
      select b.pub, b.sec into v_pub, v_sec from public._oc_bot_move(v_pub, v_sec) b;
    else
      select t.pub, t.sec into v_pub, v_sec from public._oc_take(v_pub, v_sec, v_turn, true) t;
    end if;
  else
    return;
  end if;
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;

-- 대기실로 되돌리기 (방장)
create or replace function public.oc_restart(p_code text, p_pid text, p_key text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_pub jsonb; v_sec jsonb;
begin
  select l.pub, l.sec into v_pub, v_sec from public._oc_load(p_code, p_pid, p_key, true) l;
  v_pub := (v_pub - 'seats' - 'wins' - 'round' - 'starter' - 'turn' - 'dir' - 'top' - 'color' - 'attack' - 'counts'
                  - 'deckN' - 'oc' - 'botAt' - 'winner' - 'champion' - 'ranking' - 'ev' - 'deadline')
           || jsonb_build_object('state', 'LOBBY');
  v_sec := v_sec - 'hands' - 'deck' - 'discard' - 'botOc';
  perform public._oc_save(p_code, v_pub, v_sec);
end;
$$;


-- ---------------------------------------------------------------------
-- 6. 권한 : _oc_* 는 비공개, oc_* 만 공개
-- ---------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'oc\_%' or p.proname like '\_oc\_%')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if left(f.proname, 1) <> '_' then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
