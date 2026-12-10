//! Русская нотация бросков → латинская (`2к6 + 3` → `2d6+3`).
//!
//! dnd.su пишет формулы по-русски: «к» вместо «d», пробелы и unicode-минус.
//! Статблоки, которые уезжают в чат и в макросы атаки, должны быть в том же
//! виде, что и `dnd-core/dice.rs`: `NdM+mod`.

/// Минус U+2212 и тире считаем обычным дефисом, неразрывные пробелы —
/// обычным.
pub fn unify_signs(text: &str) -> String {
    text.chars()
        .map(|ch| match ch {
            '\u{2212}' | '\u{2013}' | '\u{2014}' | '\u{2010}' => '-',
            '\u{00A0}' | '\u{2009}' | '\u{202F}' => ' ',
            other => other,
        })
        .collect()
}

/// `digits+ [пробелы] к [пробелы] digits+` → `NdM`. Отдельное «к20» (бросок
/// без количества) превращаем в «d20». Слова с «к» в середине («кожаный»)
/// не задеваем: сканер смотрит только на символы вокруг.
pub fn replace_k_dice(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch == 'к' || ch == 'К' {
            let next_is_digit = chars.get(index + 1).is_some_and(|next| next.is_ascii_digit());
            if next_is_digit {
                out.push('d');
                index += 1;
                continue;
            }
            out.push(ch);
            index += 1;
            continue;
        }
        if ch.is_ascii_digit() {
            let digits_start = index;
            let mut cursor = index;
            while cursor < chars.len() && chars[cursor].is_ascii_digit() {
                cursor += 1;
            }
            let first_run: String = chars[digits_start..cursor].iter().collect();
            let mut probe = cursor;
            while probe < chars.len() && chars[probe] == ' ' {
                probe += 1;
            }
            let mut matched = false;
            if probe < chars.len() && (chars[probe] == 'к' || chars[probe] == 'К') {
                let mut after = probe + 1;
                while after < chars.len() && chars[after] == ' ' {
                    after += 1;
                }
                if after < chars.len() && chars[after].is_ascii_digit() {
                    let second_start = after;
                    let mut tail = after;
                    while tail < chars.len() && chars[tail].is_ascii_digit() {
                        tail += 1;
                    }
                    let second_run: String = chars[second_start..tail].iter().collect();
                    out.push_str(&first_run);
                    out.push('d');
                    out.push_str(&second_run);
                    index = tail;
                    matched = true;
                }
            }
            if !matched {
                out.push_str(&first_run);
                index = cursor;
            }
            continue;
        }
        out.push(ch);
        index += 1;
    }
    out
}

/// Убирает пробелы вокруг `+`/`-` внутри формулы: «2d6 + 3» → «2d6+3».
///
/// Склеиваем только когда оператор и цифра образуют хвост броска: после
/// «1d20 5» пробел остаётся, иначе склеили бы два разных числа.
pub fn tighten_formula(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch.is_ascii_digit() || ch == 'd' || ch == 'D' {
            // Ищем хвост формулы: [пробелы] +/- [пробелы] цифра.
            let mut probe = index + 1;
            while probe < chars.len() && chars[probe] == ' ' {
                probe += 1;
            }
            if probe < chars.len() && (chars[probe] == '+' || chars[probe] == '-') {
                let mut after = probe + 1;
                while after < chars.len() && chars[after] == ' ' {
                    after += 1;
                }
                if after < chars.len() && chars[after].is_ascii_digit() {
                    out.push(ch);
                    out.push(chars[probe]);
                    index = after;
                    continue;
                }
            }
        }
        out.push(ch);
        index += 1;
    }
    out
}

/// Полная конвертация: приводит текст к латинской нотации бросков.
///
/// ```text
/// «Попадание: 5 (1к6 + 2) рубящего урона.» → «Попадание: 5 (1d6+2) рубящего урона.»
/// «2к6 + 3»                                → «2d6+3»
/// «бросьте к20»                            → «бросьте d20»
/// ```
///
/// Остальной текст не меняется.
pub fn normalize_dice_text(text: &str) -> String {
    tighten_formula(&replace_k_dice(&unify_signs(text)))
}

#[cfg(test)]
mod tests {
    use super::normalize_dice_text;

    #[test]
    fn converts_k_to_d() {
        assert_eq!(normalize_dice_text("2к6 + 3"), "2d6+3");
        assert_eq!(normalize_dice_text("2к6+3"), "2d6+3");
        assert_eq!(normalize_dice_text("1к20"), "1d20");
        assert_eq!(normalize_dice_text("2 к 6 + 1"), "2d6+1");
        assert_eq!(normalize_dice_text("2К6"), "2d6");
    }

    #[test]
    fn keeps_surrounding_text() {
        assert_eq!(
            normalize_dice_text("Попадание: 5 (1к6 + 2) рубящего урона."),
            "Попадание: 5 (1d6+2) рубящего урона."
        );
        assert_eq!(
            normalize_dice_text("Сундук восстанавливает 1к20 израсходованных зарядов."),
            "Сундук восстанавливает 1d20 израсходованных зарядов."
        );
    }

    #[test]
    fn unicode_minus_and_spaces() {
        assert_eq!(normalize_dice_text("4к6\u{2212}2"), "4d6-2");
        assert_eq!(normalize_dice_text("8к3 +\u{00A0}1"), "8d3+1");
    }

    #[test]
    fn bare_k_becomes_d_and_words_stay() {
        assert_eq!(normalize_dice_text("бросьте к20 при выпадении"), "бросьте d20 при выпадении");
        assert_eq!(normalize_dice_text("кожаный доспех, щит"), "кожаный доспех, щит");
    }

    #[test]
    fn does_not_glue_separate_numbers() {
        assert_eq!(normalize_dice_text("1d20 5 футов"), "1d20 5 футов");
        assert_eq!(normalize_dice_text("34 зм"), "34 зм");
    }
}
