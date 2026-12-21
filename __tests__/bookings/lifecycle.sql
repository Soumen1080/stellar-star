-- Run as the migration owner on a migrated test database with ON_ERROR_STOP.
BEGIN;
DO $test$
DECLARE
  place uuid := gen_random_uuid();
  package_key uuid := gen_random_uuid();
  trip uuid := gen_random_uuid();
  slug_key text := 'test-' || place::text;
  price jsonb;
  offer jsonb;
  b jsonb;
  stale jsonb;
BEGIN
  INSERT INTO public.catalog_destinations(id,slug,name,region,summary,status)
    VALUES (place,slug_key,'Test','Test','Test','published');
  INSERT INTO public.destination_revisions(slug,revision,action,content,actor_wallet)
    VALUES (slug_key,1,'publish','{}','staff');
  INSERT INTO public.catalog_packages(id,destination_id,slug,name,itinerary,price_minor,currency,status)
    VALUES (package_key,place,'test','Test',ARRAY['Test'],100,'XLM','published');
  INSERT INTO public.catalog_departures(id,package_id,starts_on,ends_on,time_zone,booking_deadline,capacity,status)
    VALUES (trip,package_key,current_date+7,current_date+8,'UTC',now()+interval '2 days',2,'open');

  price := public.change_price(jsonb_build_object('action','draft','package',package_key,
    'start',current_date-1,'end',current_date+7,'zone','UTC','reason','Initial',
    'terms','{"base":"100","kind":"percent","fee":"5","currency":"XLM","cancellation":"Test"}'::jsonb),'staff');
  PERFORM public.change_price(jsonb_build_object('action','activate','id',price->>'id','reason','Launch'),'staff');
  offer := jsonb_build_object('id',gen_random_uuid(),'departure',trip,'party',2,'version',price->>'id',
    'expires',now()+interval '15 minutes','total','210.0000000','currency','XLM');
  IF NOT public.save_booking_quote('owner',offer) THEN RAISE EXCEPTION 'Quote failed'; END IF;
  b := public.manage_booking(jsonb_build_object('quote',offer->>'id','state','requested','reason','Accept'),'owner','traveler');
  PERFORM public.change_price(jsonb_build_object('action','retire','id',price->>'id','reason','Season ended'),'staff');
  b := public.manage_booking(jsonb_build_object('id',b->>'id','version',1,'state','supplier_review','reason','Check'),'staff','operator');
  b := public.manage_booking(jsonb_build_object('id',b->>'id','version',2,'state','awaiting_payment',
    'supplierReference','confidential','reason','confidential'),'staff','operator');
  stale := public.manage_booking(jsonb_build_object('id',b->>'id','version',2,'state','cancelled','reason','Cancel'),'owner','traveler');
  IF stale->>'conflict' <> 'true' OR stale->>'state' <> 'awaiting_payment' OR stale::text LIKE '%confidential%'
     OR (SELECT reserved_seats FROM public.catalog_departures WHERE id = trip) <> 2 THEN
    RAISE EXCEPTION 'Concurrent update or projection failure';
  END IF;
  b := public.manage_booking(jsonb_build_object('id',b->>'id','version',3,'state','confirmed','reason','Paid',
    'verifiedReference',gen_random_uuid(),'amount','210.0000000','currency','XLM'),'provider','verifier');
  b := public.manage_booking(jsonb_build_object('id',b->>'id','version',4,'state','refund_pending','reason','Cancel'),'owner','traveler');
  b := public.manage_booking(jsonb_build_object('id',b->>'id','version',5,'state','refunded','reason','Returned',
    'verifiedReference',gen_random_uuid(),'amount','210.0000000','currency','XLM'),'provider','verifier');
  IF jsonb_array_length(b->'history') <> 6 OR b->'quote' <> offer OR
    (SELECT reserved_seats FROM public.catalog_departures WHERE id = trip) <> 0 THEN
    RAISE EXCEPTION 'History, snapshot or release failure';
  END IF;
END;
$test$;
ROLLBACK;
