"use client";

import { XMarkIcon } from "@heroicons/react/24/outline";
import { COUNTRIES, countryName } from "@/lib/countries";
import { Field } from "@/components/ui/Bits";
import { Button } from "@/components/ui/button";

export function CountryPicker({ label, value, onChange }: { label: string; value: string[]; onChange: (codes: string[]) => void }) {
  return (
    <>
      <Field label={label}>
        <select className="sp-select" value="" onChange={(event) => event.target.value && onChange([...value, event.target.value])}>
          <option value="">Ülke ekle</option>
          {COUNTRIES.filter(({ code }) => !value.includes(code)).map(({ code, name }) => (
            <option key={code} value={code}>{name}</option>
          ))}
        </select>
      </Field>
      {value.length > 0 && (
        <div className="sp-row" style={{ flexWrap: "wrap", gap: 6 }}>
          {value.map((code) => (
            <Button key={code} type="button" size="sm" aria-label={`${countryName(code)} ülkesini çıkar`} onClick={() => onChange(value.filter((item) => item !== code))}>
              {countryName(code)}
              <XMarkIcon aria-hidden="true" />
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

/** Lisans (CC BY 4.0) verinin göründüğü her sayfada bağlantı ister. */
export function GeoCredit() {
  return (
    <p className="sp-hint">
      Ülke bilgisi IP adresinin kayıtlarına dayanır ve yaklaşıktır; VPN kullanan ya da adresi yanlış kayıtlı ziyaretçide şaşabilir.{" "}
      <a className="sp-link" href="https://db-ip.com" target="_blank" rel="noreferrer">IP Geolocation by DB-IP</a>
    </p>
  );
}
