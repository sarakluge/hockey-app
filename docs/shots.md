# Skott på mål

Kör `020_shots.sql`, därefter `021_shot_counters_and_goalies.sql` och
`022_shot_session_identity.sql` i Supabase.
020 är oförändrad; 021 uppgraderar redan installerad skotträkning. Inga befintliga
bemannings- eller ersättningstabeller ändras. Inför uppgraderingen ska tidigare
räknande mobiler visa **Sparat**, och sedan ladda den nya appversionen. Äldre
osynkroniserade händelser utan båsdörrskoppling behålls lokalt om servern avvisar
dem; de kastas aldrig bort automatiskt.

## Det användaren räknar

Hemma- och bortapanelerna visar alltid **skott som laget skjuter**. Lagens
placering i vyn är fast. Periodvalet ändrar vilken periods siffror som visas,
men byter aldrig lagens identitet eller ordning. Det finns inga frågor om sidbyte.
Återupptagningsvyn visar period 1–3, eventuell förlängning och en totalrad före
Fortsätt räkna. Samma översikt finns under Skott per målvakt.
Totalt matchen visas även i räknarvyn när nästa periods räknare står på noll.
Totalen summerar periodernas löpande räkning. Inga resultat behöver fastställas,
och äldre fastställda siffror används inte i den aktuella sammanställningen.

Båsdörren kopplas automatiskt från bemanningen, utan väljare. Admin behåller sin
aktiva räknare eller får en ledig räknare för test. Båda lagen startar automatiskt med Målvakt 1 när ingen målvakt har angetts.
Det finns inget målvaktsval före start. Befintliga byten bevaras vid återkomst.
Under matchen finns Byt målvakt med valen Målvakt 1 och Målvakt 2. En aktiv mobil äger båsdörrens gemensamma räknare;
en annan förälder kopplad till samma spelare ser samma siffror i visningsläge.
Övertagande kräver att den tidigare mobilen synkroniseras. Historiken och skotten
följer båsdörren, medan varje händelse även behåller den faktiska användaren.
Den nya räknaren kan ångra den egna båsdörrens tidigare skott.

Tre räknelägen finns i inställningarna: båda räknar båda lagen, ett lag per
båsdörr (1 hemma, 2 borta) och den egna båsdörren räknar allt. Ingen extra räknare
skapas när en förälder bara öppnar vyn. I dubbelläget deltar endast båsdörrar med minst ett aktivt skott i aktuell period.
En räknare på 0–0 ignoreras, även om den är ansluten. Om bara en har räknat används
dess siffror direkt. En räknare på exempelvis 0–3 deltar med båda lagens siffror.
Tidigare perioder och ångrade skott gör inte en 0–0-räknare aktiv. I ensam-läget
används bara den valda båsdörrens siffror, och i delat läge används hemma från
dörr 1 och borta från dörr 2. Byten av läge behåller tidigare registreringar;
kontrollera resultatet om ni byter från dubbelräkning till summerad räkning.

## Målvakter och OVR

Målvakter väljs separat för respektive lag: Målvakt 1 eller Målvakt 2.
Ingen inmatning av nummer eller namn krävs. Tidigare angivna etiketter bevaras.
Om målvakt 1 återkommer efter ett byte samlas dess skott i en OVR-rad; varje
bytes separata händelse-ID bevaras i historiken.
Skott från hemmalaget kopplas till bortamålvakten och tvärtom. Ett byte skapar
en ny oföränderlig målvaktsperiod efter en synkroniseringsbarriär. Tidigare skott
behåller sitt ursprungliga målvakts-ID; en ångring följer också det skottets ID.
Målvakten följer med till nästa period tills ett nytt byte registreras. Ett byte
i period 2 ändrar inte målvakten som används när period 1 granskas/korrigeras.

Skott innan någon målvakt angetts visas som **Ej fördelat**. Appen försöker inte
tillskriva dem en målvakt i efterhand. Skott per målvakt visar en tabell per lag
med Målvakt 1 och Målvakt 2, per period och totalt. Målvakt 1:s skott
slås ihop även om den bytts ut och kommit tillbaka. Sammanställningen uppdateras
direkt från händelserna, inklusive lokalt köade tryck och ångringar. Snittregeln
är samma som i räknarvyn. Det finns ingen fastställandeknapp eller manuellt
periodresultat. Detta är ett läsunderlag; appen skickar ingenting till OVR.

Äldre `shot_results`, historik och RPC för fastställande finns kvar i databasen
för bakåtkompatibilitet men används inte av det aktuella gränssnittet eller
löpande totalsiffror. Befintliga bemannings- och ersättningsfunktioner ändras inte.

## Sparning och samtidighet

Varje tryck får ett UUID och lagras först i en atomär IndexedDB-transaktion.
Därefter skickas det till `shot_command`. Servern låser matchens sessionsrad,
kontrollerar aktuella teambehörigheter, aktiv mobil och unikt händelse-ID.
Händelser ändras inte i efterhand. Samma skott kan bara ångras en gång.
Även flera flikar skyddas av IndexedDB:s transaktionslås.

Målvaktsbyte, byte av läge och övertagande använder en barriär:
pausa, töm köerna på aktiva räknarmobiler, kvittera samma servergenererade token,
genomför ändringen. Visningsmobiler blockerar inte. En kvitterad räknare kan
inte skicka fler skott före avslutad paus. Bara mobilen som initierade rätt
åtgärd kan slutföra den. Revisionen kontrolleras också. En offline-räknare måste
öppna appen igen före ändringen; ingen adminförbikoppling ignorerar en okänd kö.
Förlorad/rensad lagring på en aktiv räknarmobil kan därför kräva manuell kontroll
och databasåtgärd. Väntan kan avbrytas i gränssnittet.

Realtime på sessionsraden utlöser en konsekvent snapshot. Pollning var tredje
sekund samt återanslutning/fokus återhämtar missade meddelanden. Tidigare öppnade
räknare synkas även när dialogen är stängd. Mobilens operativsystem kan pausa
JavaScript; synk fortsätter när appen blir aktiv igen.

Produktionsbygget förladdar det publika appskalet i befintlig service worker.
Gränssnittet använder diskret sparstatus och en kompakt väntestatus vid synk.
Informations- och äldre-datavarningar visas inte som alert-rutor. Fel som kräver
åtgärd samt felaktiga målvaktsdelsummor visas som vanlig feltext.

API-svar cachelagras inte där. IndexedDB lagrar tidigare öppnade räknare för
återställning vid offline-omstart med sparad inloggning. Appen och räknaren måste
ha öppnats online en gång. Servern kontrollerar behörigheten på nytt vid synk.

## Verifiering

- `npm test`: befintliga tester och PGlite-tester av RPC, RLS, idempotens,
  familjedelad båsdörr, övertagande, målvaktsbyte, perioder och OVR-fördelning.
- `npm run build`: typkontroll, produktionsbygge och offline-manifest.
- Starta `npm run dev -- --port 5178`, kör
  `node scripts/check-shots-browser.mjs`. Tre mobilvyer använder riktiga RPC-
  funktioner i en isolerad PGlite-databas via Playwright-intercept. Testar
  extra förälder, offline/återanslutning, målvaktsbyten, övertagande/ångring,
  räknelägen, OVR, omladdning och samtidiga IndexedDB-transaktioner.
- Starta `npx vite preview --host 127.0.0.1 --port 5179` efter bygget, kör
  `node scripts/check-shots-offline.mjs`. Testar produktionsskal/service worker,
  full offline-omladdning, sparad period och nya köade skott.

Webbläsarskripten använder installerade Chrome på macOS; `CHROME_PATH` kan anges.
De använder testdata och gör inga Supabase-skrivningar. Liveprov med riktiga
Supabase-inloggningar, Realtime och fysiskt mobillås ingår inte i automatiseringen.

## Nollställning i databasen

022 tilldelar varje sessionsrad ett separat `instance_id`. Efter tömning och
återskapande byts ID:t, så att en gammal IndexedDB-kopia inte kan vinna över den
nya sessionens lägre revisionsnummer. Samma sessions äldre svar ignoreras
fortfarande. Redan ersatta sessions-ID:n sparas lokalt för att även ignorera
försenade svar från tidigare sessioner.

Vid en identifierad nollställning töms den visade räkningen och vald period blir

1. Tidigare osynkroniserade tryck flyttas till `archived_pending` i IndexedDB;
   de återförs inte till den nollställda servern. Appen upptäcker även en tom,
   återskapad pre-022-server med lägre revision för användare som redan tömt sina
   tabeller. Kör 022 före framtida nollställningar för säker identifiering även om
   någon hunnit börja räkna igen. Detta ändrar inga skott i Supabase i sig.

Snittet avrundas per period till närmaste heltal (halva skott uppåt).
Målvaktsraderna fördelas så att summan stämmer med periodens avrundade skott.
Ingen kvittens eller markering krävs för rapportering till OVR.

Tom målbur kan inte väljas i skotträknaren. Räkna bara skott mot målvakt;
mål i tom bur hanteras av OVR-personen. Äldre registreringar mot tom bur
bevaras i historiken men visas inte som en rad i sammanställningen, även i gamla matcher.
