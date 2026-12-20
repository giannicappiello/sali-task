begin;
insert into public.workspace_schermate(codice,nome,descrizione,provider,percorso,chiave_componente,protetta,attiva,ordine,area,aree,icona)
values('produzione.preventivi','PREVENTIVI','Costi preventivi aggiornati e confronto con i prezzi dell’ultimo OC.','workspace','/preventivi-produzioni','ProductionEstimates',false,true,435,'produzione',array['produzione'],'calculator')
on conflict(codice) do update set nome=excluded.nome,descrizione=excluded.descrizione,provider=excluded.provider,percorso=excluded.percorso,chiave_componente=excluded.chiave_componente,area=excluded.area,aree=excluded.aree,attiva=true;
insert into public.workspace_moduli_schermate(modulo_codice,schermata_codice,ordine,predefinita,visibile_menu)
select 'progremes','produzione.preventivi',coalesce(max(ordine),0)+10,false,true from public.workspace_moduli_schermate where modulo_codice='progremes' and schermata_codice<>'produzione.preventivi'
on conflict(modulo_codice,schermata_codice) do update set visibile_menu=true;
notify pgrst,'reload schema';
commit;
