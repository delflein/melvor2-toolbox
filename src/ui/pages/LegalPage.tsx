/**
 * Legal notice (Impressum) and privacy policy, full text in German and English with a switch.
 * Default language: German for German browsers, English otherwise. The rest of the app is English.
 */
import { useState } from 'preact/hooks';
import { OPERATOR, operatorComplete, REPO_URL } from '../../legal.ts';
import { Segmented } from '../components/kit.tsx';
import './legal.css';

export type Lang = 'de' | 'en';

function defaultLang(): Lang {
  try {
    return typeof navigator !== 'undefined' && /^de\b/i.test(navigator.language) ? 'de' : 'en';
  } catch {
    return 'en';
  }
}

function LangSwitch(props: { lang: Lang; onChange: (l: Lang) => void }) {
  return (
    <div class="legal-lang">
      <Segmented
        options={[
          { id: 'de', label: 'Deutsch' },
          { id: 'en', label: 'English' },
        ]}
        value={props.lang}
        onChange={props.onChange}
      />
    </div>
  );
}

function Operator(props: { lang: Lang }) {
  if (!operatorComplete()) {
    return <p class="notice">{props.lang === 'de' ? 'Die Anbieterangaben werden derzeit ergänzt.' : 'Operator details are being added.'}</p>;
  }
  return (
    <p>
      {OPERATOR.name}
      {OPERATOR.address.map((l) => [<br key={`b${l}`} />, l])}
      <br />
      {props.lang === 'de' ? OPERATOR.country : 'Germany'}
      <br />
      E-Mail: <a href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</a>
    </p>
  );
}

const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;

// ------------------------------------------------------------------ Impressum

function ImpressumDe() {
  return (
    <>
      <h1>Impressum</h1>
      <h2>Anbieter und Kontakt</h2>
      <Operator lang="de" />
      <h2>Hinweis</h2>
      <p>
        Die Melvor 2 Toolbox ist ein privates, unentgeltliches Fan-Projekt. Sie ist kein offizielles Produkt, steht in
        keiner Verbindung zu Jagex Ltd. oder Games by Malcs PTY LTD und wird von diesen weder unterstützt noch geprüft.
        „Melvor Idle“ sowie alle Spielinhalte, Namen und Grafiken des Spiels sind Eigentum von Games by Malcs PTY LTD
        bzw. Jagex Ltd.
      </p>
      <p>
        Alle Berechnungen sind Schätzungen (Erwartungswerte) ohne Gewähr. Rechteinhaber, die mit der Verwendung von
        Spielinhalten nicht einverstanden sind, erreichen mich unter der oben genannten E-Mail-Adresse; berechtigte
        Anliegen werden umgehend umgesetzt.
      </p>
      <h2>Haftung für Links</h2>
      <p>
        Diese Seite enthält Links zu externen Websites Dritter, auf deren Inhalte ich keinen Einfluss habe. Für diese
        Inhalte ist stets der jeweilige Anbieter verantwortlich. Bei Bekanntwerden von Rechtsverletzungen werden
        entsprechende Links umgehend entfernt.
      </p>
      <h2>Quellcode</h2>
      <p><a href={REPO_URL} {...ext}>{REPO_URL}</a></p>
    </>
  );
}

function ImpressumEn() {
  return (
    <>
      <h1>Legal notice (Impressum)</h1>
      <h2>Operator and contact</h2>
      <Operator lang="en" />
      <h2>Notice</h2>
      <p>
        Melvor 2 Toolbox is a private, free fan project. It is not an official product, is not affiliated with Jagex
        Ltd. or Games by Malcs PTY LTD, and is not endorsed or reviewed by them. “Melvor Idle” and all game content,
        names and graphics are the property of Games by Malcs PTY LTD and/or Jagex Ltd.
      </p>
      <p>
        All calculations are estimates (expected values) without guarantee. Rights holders who object to the use of
        game content can reach me at the e-mail address above; legitimate requests will be acted on promptly.
      </p>
      <h2>Liability for links</h2>
      <p>
        This site contains links to external third-party websites whose content I have no control over. The respective
        provider is always responsible for that content. Links will be removed promptly if any infringement becomes
        known.
      </p>
      <h2>Source code</h2>
      <p><a href={REPO_URL} {...ext}>{REPO_URL}</a></p>
      <p class="muted">In case of doubt, the German version applies.</p>
    </>
  );
}

// ------------------------------------------------------------------ privacy

const GITHUB_PRIVACY_DE = 'https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement';
const GITHUB_PRIVACY_EN = 'https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement';

function PrivacyDe() {
  return (
    <>
      <h1>Datenschutzerklärung</h1>
      <h2>1. Verantwortlicher</h2>
      <Operator lang="de" />
      <h2>2. Kurzfassung</h2>
      <p>
        Die Toolbox hat kein eigenes Backend. Deine Spielstände werden ausschließlich in deinem Browser verarbeitet und
        gespeichert und nie an mich oder Dritte übertragen. Es gibt keine Cookies, kein Tracking, keine Analyse-Tools,
        keine Werbung und keine Inhalte von Drittanbietern (keine externen Schriftarten, Skripte oder CDNs).
      </p>
      <h2>3. Hosting durch GitHub Pages</h2>
      <p>
        Die Website wird über GitHub Pages bereitgestellt, einen Dienst der GitHub Inc., 88 Colin P. Kelly Jr.
        Street, San Francisco, CA 94107, USA. (Die Desktop-App lädt die Toolbox aus ihren eigenen Dateien.) Beim Aufruf der Seite verarbeitet GitHub technisch notwendige Daten,
        insbesondere deine IP-Adresse, Datum und Uhrzeit des Abrufs, die aufgerufene Datei sowie Browser- und
        Betriebssysteminformationen (Server-Logfiles), um die Seite auszuliefern und die Sicherheit des Dienstes zu
        gewährleisten. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; mein berechtigtes Interesse liegt in der
        sicheren und zuverlässigen Bereitstellung dieser Website. Ich selbst habe keinen Zugriff auf diese Logfiles.
      </p>
      <p>
        Dabei kann eine Übermittlung in die USA erfolgen. GitHub ist unter dem EU-US Data Privacy Framework
        zertifiziert; die Übermittlung stützt sich auf den Angemessenheitsbeschluss der EU-Kommission (Art. 45 DSGVO).
        Weitere Informationen: <a href={GITHUB_PRIVACY_DE} {...ext}>GitHub-Datenschutzerklärung</a>.
      </p>
      <h2>4. Verarbeitung in deinem Browser</h2>
      <ul>
        <li>
          <b>Spielstände:</b> Ein eingefügter Speicherstand oder eine ausgewählte <code>.sav</code>-Datei wird nur in
          deinem Browser ausgewertet. Profile und frühere Importe werden im lokalen Speicher deines Browsers
          (IndexedDB) abgelegt, damit du Fortschritt vergleichen kannst. Diese Daten verlassen dein Gerät nicht. Du
          kannst sie jederzeit über „Profiles“ oder durch Löschen der Website-Daten in deinem Browser entfernen.
        </li>
        <li>
          <b>Snapshot-Links:</b> Ein geteilter Link enthält eine Zusammenfassung deines Fortschritts (Charaktername,
          Level, Mastery-Punkte u. Ä.) im Teil hinter dem „#“. Dieser Teil wird beim Öffnen nicht an den Server
          gesendet; sichtbar ist er für alle, denen du den Link gibst.
        </li>
      </ul>
      <p>Rechtsgrundlage für diese lokale Verarbeitung ist Art. 6 Abs. 1 lit. b bzw. f DSGVO (Bereitstellung der von dir genutzten Funktionen).</p>
      <h2>4a. Desktop-App</h2>
      <p>
        Die optionale Desktop-App liest die Spielstand-Dateien des Spiels ausschließlich lokal auf deinem Rechner und
        speichert ihre Daten nur lokal. Sie fragt 10 Sekunden nach dem Start und danach alle 6 Stunden bei{' '}
        <code>api.github.com</code> nach einer neuen Version und lädt Updates von GitHub herunter. Dabei sieht GitHub
        deine IP-Adresse; es gilt die oben genannte Datenschutzerklärung von GitHub (EU-US Data Privacy Framework).
        Darüber hinaus wird nichts an Dritte oder an mich gesendet.
      </p>
      <h2>5. Deine Rechte</h2>
      <p>
        Du hast das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der
        Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) und Widerspruch (Art. 21). Da ich selbst keine
        personenbezogenen Daten von dir erhalte oder speichere, betreffen diese Rechte in der Praxis vor allem die
        Server-Logfiles bei GitHub. Außerdem hast du das Recht, dich bei einer Datenschutz-Aufsichtsbehörde zu
        beschweren (Art. 77 DSGVO).
      </p>
    </>
  );
}

function PrivacyEn() {
  return (
    <>
      <h1>Privacy policy</h1>
      <h2>1. Controller</h2>
      <Operator lang="en" />
      <h2>2. Summary</h2>
      <p>
        The toolbox has no backend of its own. Your saves are processed and stored only in your browser and are never
        transmitted to me or to third parties. There are no cookies, no tracking, no analytics, no ads and no
        third-party content (no external fonts, scripts or CDNs).
      </p>
      <h2>3. Hosting by GitHub Pages</h2>
      <p>
        The website is served via GitHub Pages, a service of GitHub Inc., 88 Colin P. Kelly Jr. Street, San Francisco,
        CA 94107, USA. (The desktop app loads the toolbox from its own files.) When you open the site, GitHub processes technically necessary data, in particular your IP
        address, date and time of the request, the requested file and browser/operating-system information (server log
        files), in order to deliver the site and keep the service secure. The legal basis is Art. 6(1)(f) GDPR; my
        legitimate interest is the secure and reliable provision of this website. I have no access to these log files
        myself.
      </p>
      <p>
        This may involve a transfer to the USA. GitHub is certified under the EU-US Data Privacy Framework; the transfer
        is based on the European Commission's adequacy decision (Art. 45 GDPR). More information:{' '}
        <a href={GITHUB_PRIVACY_EN} {...ext}>GitHub Privacy Statement</a>.
      </p>
      <h2>4. Processing in your browser</h2>
      <ul>
        <li>
          <b>Saves:</b> A pasted save string or a selected <code>.sav</code> file is analysed only in your browser.
          Profiles and earlier imports are stored in your browser's local storage (IndexedDB) so you can compare
          progress. This data never leaves your device. You can remove it at any time via “Profiles” or by clearing
          this site's data in your browser.
        </li>
        <li>
          <b>Snapshot links:</b> A shared link contains a summary of your progress (character name, levels, mastery
          points etc.) in the part after the “#”. Browsers do not send this part to the server when the link is opened;
          it is visible to anyone you share the link with.
        </li>
      </ul>
      <p>The legal basis for this local processing is Art. 6(1)(b) or (f) GDPR (providing the features you use).</p>
      <h2>4a. Desktop app</h2>
      <p>
        The optional desktop app reads the game's save files only locally on your computer and stores its data only
        locally. It checks <code>api.github.com</code> for a new version 10 seconds after start and every 6 hours
        afterwards, and downloads updates from GitHub. GitHub therefore sees your IP address; GitHub's privacy
        statement and the EU-US Data Privacy Framework wording above apply. Nothing else is sent to third parties or
        to me.
      </p>
      <h2>5. Your rights</h2>
      <p>
        You have the right of access (Art. 15 GDPR), rectification (Art. 16), erasure (Art. 17), restriction of
        processing (Art. 18), data portability (Art. 20) and objection (Art. 21). Since I do not receive or store any
        personal data about you, in practice these rights mainly concern GitHub's server log files. You also have the
        right to lodge a complaint with a data protection supervisory authority (Art. 77 GDPR).
      </p>
      <p class="muted">In case of doubt, the German version applies.</p>
    </>
  );
}

// ------------------------------------------------------------------ pages

export function ImpressumPage(props: { initialLang?: Lang }) {
  const [lang, setLang] = useState<Lang>(props.initialLang ?? defaultLang());
  return (
    <section class="legal" lang={lang}>
      <LangSwitch lang={lang} onChange={setLang} />
      {lang === 'de' ? <ImpressumDe /> : <ImpressumEn />}
    </section>
  );
}

export function PrivacyPage(props: { initialLang?: Lang }) {
  const [lang, setLang] = useState<Lang>(props.initialLang ?? defaultLang());
  return (
    <section class="legal" lang={lang}>
      <LangSwitch lang={lang} onChange={setLang} />
      {lang === 'de' ? <PrivacyDe /> : <PrivacyEn />}
    </section>
  );
}
