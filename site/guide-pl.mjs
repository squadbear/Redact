// Polish counterpart to the PDF guide. Keep its route independent of the English guide directory.
export const polishPdf = {
  slug: "jak-zanonimizowac-pdf",
  title: "Jak zanonimizować PDF przed udostępnieniem",
  description:
    "Jak usunąć dane osobowe z pliku PDF w przeglądarce, sprawdzić skany i podpisy oraz skontrolować gotową kopię przed wysłaniem.",
  topic: "Dokumenty PDF",
  readingTime: "3 min czytania",
  intro:
    "Masz wysłać umowę do konsultacji. Odbiorca potrzebuje treści klauzuli, ale nazwisko klienta, adres i podpis są mu zbędne. Czasem wystarczy przekazać sam fragment. Jeśli potrzebny jest cały PDF, przygotuj osobną kopię i sprawdź, co można z niej odczytać.",
  sections: [
    {
      id: "zakres",
      heading: "Ustal, które informacje mają zostać",
      html: `<p>Wypisz dane, które znasz z dokumentu. Przy umowie mogą to być nazwiska stron, numery PESEL, adresy, rachunki bankowe i dane pełnomocników. Sprawdź też numer sprawy, stopkę kancelarii i nazwę pliku. Połączenie miejscowości, stanowiska i daty zdarzenia może wskazać konkretną osobę nawet po usunięciu nazwiska.</p><p>Jeśli odbiorca ma porównać zapisy umowy z aneksem, przydadzą się spójne oznaczenia stron. Jeśli ma zobaczyć tylko układ dokumentu, wybrane dane możesz całkowicie usunąć.</p>`,
    },
    {
      id: "przeglad",
      heading: "Otwórz plik i przejrzyj wykryte dane",
      html: `<ol><li>Otwórz Redact i wybierz PDF. Jeśli potrzebujesz jednorazowej sesji, wybierz w aplikacji „Open an incognito tab”. Dokumenty pozostają wtedy w pamięci karty do jej zamknięcia. Pobrany plik zostaje na dysku.</li><li>Przejrzyj wyróżnione fragmenty. Wyszukaj również krótki zapis nazwiska, adres e-mail i końcówkę numeru rachunku. Ręcznie zaznacz pominięte wystąpienia.</li><li>Obejrzyj każdą stronę. Podpis, pieczęć lub nazwisko na zdjęciu mogą być niewidoczne dla detektora tekstu. Zaznacz taki obszar w podglądzie PDF.</li></ol><p>Jeśli cała strona jest skanem bez warstwy tekstowej, Redact nie rozpozna tekstu na obrazie. Taką stronę możesz w całości zaczernić przy eksporcie. Gdy musisz zachować jej fragment, sprawdź obraz ręcznie i zaznacz wszystkie poufne miejsca.</p>`,
    },
    {
      id: "eksport",
      heading: "Dobierz sposób zastąpienia danych",
      html: `<p>Do kopii przeznaczonej do udostępnienia wybierz styl PDF <strong>Black boxes</strong>. Redact usuwa zaznaczony tekst z pliku i wstawia w jego miejscu czarne pola. Samo narysowanie ciemnego prostokąta w edytorze PDF może pozostawić pod spodem tekst do skopiowania.</p><p>Do analizy kilku plików wybierz jedną kolekcję, tryb <strong>Indexed</strong> i styl <strong>Replacement text</strong>. Ta sama rozpoznana osoba dostanie np. oznaczenie <code>[PERSON_NAME_1]</code> w umowie i aneksie. Jeśli zapiszesz klucz powiązań, chroń go hasłem i przechowuj oddzielnie. Taki zestaw pozwala odtworzyć powiązania z osobami i służy do pseudonimizacji.</p>`,
    },
    {
      id: "kontrola",
      heading: "Sprawdź kopię przeznaczoną do wysłania",
      html: `<p>Przeczytaj komunikaty z kontroli eksportu. Następnie otwórz pobraną kopię w innym czytniku PDF. Wyszukaj znane nazwisko i jego fragment. Spróbuj zaznaczyć i skopiować tekst z okolic zaczernienia. Obejrzyj podpisy, pieczęcie oraz strony ze skanami w powiększeniu.</p><p>Na końcu przeczytaj dokument z perspektywy odbiorcy. Czy z treści wiadomo, o kogo chodzi? Zmień ujawniającą dane nazwę pliku i upewnij się, że załączasz sprawdzoną kopię. Jeżeli odbiorca potrzebuje tylko jednej klauzuli, możesz skopiować sam jej sprawdzony tekst.</p>`,
    },
  ],
};
