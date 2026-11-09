//! Made-up people for sign-up scenarios: `{{fake.first_name}}`,
//! `{{fake.username}}`, `{{fake.password}}`, `{{fake.birth_year}}`...
//!
//! One person per run: every `fake.*` placeholder of a run describes the
//! same invented human, in the language of the profile's browser (or the
//! `fake_locale` variable), so the name, the login and the birthday agree
//! with each other and with the profile's geo.

use rand::RngExt;

struct Names {
  male: &'static [&'static str],
  female: &'static [&'static str],
  last: &'static [&'static str],
  months: [&'static str; 12],
  cities: &'static [&'static str],
  domains: &'static [&'static str],
  country: &'static str,
}

static EN: Names = Names {
  male: &[
    "James", "John", "Robert", "Michael", "William", "David", "Daniel", "Matthew", "Andrew",
    "Joshua", "Ryan", "Tyler", "Brandon", "Kevin", "Jason", "Eric", "Adam", "Nathan", "Kyle",
    "Justin",
  ],
  female: &[
    "Emily", "Jessica", "Sarah", "Ashley", "Jennifer", "Amanda", "Megan", "Lauren", "Rachel",
    "Hannah", "Olivia", "Emma", "Madison", "Brittany", "Samantha", "Nicole", "Taylor", "Kayla",
    "Rebecca", "Abigail",
  ],
  last: &[
    "Smith", "Johnson", "Williams", "Brown", "Jones", "Miller", "Davis", "Wilson", "Anderson",
    "Taylor", "Thomas", "Moore", "Martin", "Jackson", "Thompson", "White", "Harris", "Clark",
    "Lewis", "Walker", "Hall", "Young", "Allen", "King",
  ],
  months: [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ],
  cities: &[
    "New York", "Chicago", "Houston", "Phoenix", "Dallas", "Austin", "Denver", "Seattle", "Boston",
    "Atlanta", "Miami", "Portland",
  ],
  domains: &["gmail.com", "outlook.com", "yahoo.com", "icloud.com"],
  country: "US",
};

static RU: Names = Names {
  male: &[
    "Александр",
    "Дмитрий",
    "Максим",
    "Сергей",
    "Андрей",
    "Алексей",
    "Артём",
    "Илья",
    "Кирилл",
    "Михаил",
    "Никита",
    "Иван",
    "Егор",
    "Роман",
    "Павел",
    "Денис",
    "Евгений",
    "Владимир",
    "Антон",
    "Олег",
  ],
  female: &[
    "Анастасия",
    "Мария",
    "Анна",
    "Екатерина",
    "Дарья",
    "Елена",
    "Ольга",
    "Наталья",
    "Татьяна",
    "Юлия",
    "Ирина",
    "Алина",
    "Виктория",
    "Ксения",
    "Полина",
    "Светлана",
    "Марина",
    "Валерия",
    "Софья",
    "Кристина",
  ],
  last: &[
    "Иванов",
    "Смирнов",
    "Кузнецов",
    "Попов",
    "Васильев",
    "Петров",
    "Соколов",
    "Михайлов",
    "Новиков",
    "Фёдоров",
    "Морозов",
    "Волков",
    "Алексеев",
    "Лебедев",
    "Семёнов",
    "Егоров",
    "Павлов",
    "Козлов",
    "Степанов",
    "Николаев",
    "Орлов",
    "Андреев",
    "Макаров",
    "Никитин",
  ],
  months: [
    "Январь",
    "Февраль",
    "Март",
    "Апрель",
    "Май",
    "Июнь",
    "Июль",
    "Август",
    "Сентябрь",
    "Октябрь",
    "Ноябрь",
    "Декабрь",
  ],
  cities: &[
    "Москва",
    "Санкт-Петербург",
    "Новосибирск",
    "Екатеринбург",
    "Казань",
    "Нижний Новгород",
    "Самара",
    "Ростов-на-Дону",
    "Краснодар",
    "Воронеж",
    "Пермь",
    "Уфа",
  ],
  domains: &["gmail.com", "mail.ru", "yandex.ru", "bk.ru"],
  country: "RU",
};

static UK: Names = Names {
  male: &[
    "Олександр",
    "Андрій",
    "Дмитро",
    "Максим",
    "Сергій",
    "Іван",
    "Михайло",
    "Богдан",
    "Тарас",
    "Юрій",
    "Василь",
    "Олег",
    "Віктор",
    "Роман",
    "Назар",
    "Денис",
    "Артем",
    "Ярослав",
    "Павло",
    "Микола",
  ],
  female: &[
    "Олена",
    "Наталія",
    "Тетяна",
    "Оксана",
    "Ірина",
    "Юлія",
    "Анна",
    "Марія",
    "Катерина",
    "Вікторія",
    "Світлана",
    "Галина",
    "Софія",
    "Дарина",
    "Анастасія",
    "Христина",
    "Людмила",
    "Ольга",
    "Яна",
    "Аліна",
  ],
  last: &[
    "Шевченко",
    "Бойко",
    "Коваленко",
    "Бондаренко",
    "Ткаченко",
    "Кравченко",
    "Олійник",
    "Шевчук",
    "Поліщук",
    "Мельник",
    "Савченко",
    "Лисенко",
    "Руденко",
    "Марченко",
    "Мороз",
    "Петренко",
    "Клименко",
    "Павленко",
    "Кравчук",
    "Гончаренко",
  ],
  months: [
    "Січень",
    "Лютий",
    "Березень",
    "Квітень",
    "Травень",
    "Червень",
    "Липень",
    "Серпень",
    "Вересень",
    "Жовтень",
    "Листопад",
    "Грудень",
  ],
  cities: &[
    "Київ",
    "Харків",
    "Одеса",
    "Дніпро",
    "Львів",
    "Запоріжжя",
    "Вінниця",
    "Полтава",
    "Черкаси",
    "Житомир",
  ],
  domains: &["gmail.com", "ukr.net", "i.ua"],
  country: "UA",
};

static DE: Names = Names {
  male: &[
    "Lukas",
    "Leon",
    "Finn",
    "Jonas",
    "Paul",
    "Felix",
    "Maximilian",
    "Elias",
    "Noah",
    "Ben",
    "Tim",
    "Jan",
    "Niklas",
    "Moritz",
    "Tobias",
    "Florian",
    "Sebastian",
    "Philipp",
    "Julian",
    "Daniel",
  ],
  female: &[
    "Anna",
    "Lea",
    "Lena",
    "Hannah",
    "Sophie",
    "Laura",
    "Julia",
    "Sarah",
    "Lisa",
    "Marie",
    "Emma",
    "Mia",
    "Katharina",
    "Johanna",
    "Jana",
    "Nina",
    "Clara",
    "Paula",
    "Vanessa",
    "Melanie",
  ],
  last: &[
    "Müller",
    "Schmidt",
    "Schneider",
    "Fischer",
    "Weber",
    "Meyer",
    "Wagner",
    "Becker",
    "Schulz",
    "Hoffmann",
    "Koch",
    "Richter",
    "Klein",
    "Wolf",
    "Schröder",
    "Neumann",
    "Schwarz",
    "Zimmermann",
    "Braun",
    "Krüger",
  ],
  months: [
    "Januar",
    "Februar",
    "März",
    "April",
    "Mai",
    "Juni",
    "Juli",
    "August",
    "September",
    "Oktober",
    "November",
    "Dezember",
  ],
  cities: &[
    "Berlin",
    "Hamburg",
    "München",
    "Köln",
    "Frankfurt",
    "Stuttgart",
    "Düsseldorf",
    "Leipzig",
    "Dortmund",
    "Bremen",
    "Dresden",
    "Hannover",
  ],
  domains: &["gmail.com", "gmx.de", "web.de", "t-online.de"],
  country: "DE",
};

static FR: Names = Names {
  male: &[
    "Lucas",
    "Hugo",
    "Louis",
    "Gabriel",
    "Arthur",
    "Jules",
    "Thomas",
    "Nathan",
    "Théo",
    "Maxime",
    "Antoine",
    "Alexandre",
    "Nicolas",
    "Julien",
    "Romain",
    "Clément",
    "Baptiste",
    "Mathis",
    "Quentin",
    "Paul",
  ],
  female: &[
    "Emma", "Léa", "Chloé", "Manon", "Camille", "Inès", "Sarah", "Jade", "Louise", "Juliette",
    "Clara", "Lucie", "Marie", "Pauline", "Laura", "Mathilde", "Julie", "Océane", "Margaux",
    "Anaïs",
  ],
  last: &[
    "Martin", "Bernard", "Dubois", "Thomas", "Robert", "Richard", "Petit", "Durand", "Leroy",
    "Moreau", "Simon", "Laurent", "Lefebvre", "Michel", "Garcia", "David", "Bertrand", "Roux",
    "Vincent", "Fournier",
  ],
  months: [
    "janvier",
    "février",
    "mars",
    "avril",
    "mai",
    "juin",
    "juillet",
    "août",
    "septembre",
    "octobre",
    "novembre",
    "décembre",
  ],
  cities: &[
    "Paris",
    "Marseille",
    "Lyon",
    "Toulouse",
    "Nice",
    "Nantes",
    "Strasbourg",
    "Montpellier",
    "Bordeaux",
    "Lille",
    "Rennes",
  ],
  domains: &["gmail.com", "orange.fr", "free.fr", "hotmail.fr"],
  country: "FR",
};

static ES: Names = Names {
  male: &[
    "Hugo",
    "Martín",
    "Lucas",
    "Mateo",
    "Daniel",
    "Pablo",
    "Alejandro",
    "Javier",
    "Diego",
    "Adrián",
    "Álvaro",
    "David",
    "Sergio",
    "Carlos",
    "Manuel",
    "Jorge",
    "Iván",
    "Raúl",
    "Rubén",
    "Marcos",
  ],
  female: &[
    "Lucía", "Sofía", "María", "Martina", "Paula", "Julia", "Laura", "Carmen", "Ana", "Elena",
    "Sara", "Alba", "Claudia", "Irene", "Marta", "Andrea", "Cristina", "Natalia", "Raquel",
    "Nerea",
  ],
  last: &[
    "García",
    "Rodríguez",
    "González",
    "Fernández",
    "López",
    "Martínez",
    "Sánchez",
    "Pérez",
    "Gómez",
    "Martín",
    "Jiménez",
    "Ruiz",
    "Hernández",
    "Díaz",
    "Moreno",
    "Muñoz",
    "Álvarez",
    "Romero",
    "Navarro",
    "Torres",
  ],
  months: [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
  ],
  cities: &[
    "Madrid",
    "Barcelona",
    "Valencia",
    "Sevilla",
    "Zaragoza",
    "Málaga",
    "Murcia",
    "Bilbao",
    "Alicante",
    "Córdoba",
    "Valladolid",
  ],
  domains: &["gmail.com", "hotmail.es", "yahoo.es", "outlook.es"],
  country: "ES",
};

static PT: Names = Names {
  male: &[
    "Miguel",
    "Arthur",
    "Gabriel",
    "Heitor",
    "Davi",
    "Lucas",
    "Pedro",
    "Matheus",
    "Rafael",
    "Gustavo",
    "Felipe",
    "Bruno",
    "Thiago",
    "Rodrigo",
    "João",
    "Guilherme",
    "Leonardo",
    "Diego",
    "Vinícius",
    "Eduardo",
  ],
  female: &[
    "Alice",
    "Sophia",
    "Helena",
    "Valentina",
    "Laura",
    "Isabella",
    "Manuela",
    "Júlia",
    "Beatriz",
    "Mariana",
    "Larissa",
    "Camila",
    "Amanda",
    "Fernanda",
    "Gabriela",
    "Letícia",
    "Bruna",
    "Carolina",
    "Aline",
    "Patrícia",
  ],
  last: &[
    "Silva",
    "Santos",
    "Oliveira",
    "Souza",
    "Rodrigues",
    "Ferreira",
    "Alves",
    "Pereira",
    "Lima",
    "Gomes",
    "Costa",
    "Ribeiro",
    "Martins",
    "Carvalho",
    "Almeida",
    "Lopes",
    "Soares",
    "Fernandes",
    "Vieira",
    "Barbosa",
  ],
  months: [
    "janeiro",
    "fevereiro",
    "março",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
  ],
  cities: &[
    "São Paulo",
    "Rio de Janeiro",
    "Brasília",
    "Salvador",
    "Fortaleza",
    "Belo Horizonte",
    "Manaus",
    "Curitiba",
    "Recife",
    "Porto Alegre",
  ],
  domains: &["gmail.com", "hotmail.com", "outlook.com", "uol.com.br"],
  country: "BR",
};

static IT: Names = Names {
  male: &[
    "Leonardo",
    "Francesco",
    "Alessandro",
    "Lorenzo",
    "Mattia",
    "Andrea",
    "Gabriele",
    "Riccardo",
    "Tommaso",
    "Edoardo",
    "Marco",
    "Luca",
    "Davide",
    "Simone",
    "Federico",
    "Stefano",
    "Matteo",
    "Giuseppe",
    "Antonio",
    "Paolo",
  ],
  female: &[
    "Sofia",
    "Giulia",
    "Aurora",
    "Alice",
    "Ginevra",
    "Emma",
    "Giorgia",
    "Greta",
    "Beatrice",
    "Anna",
    "Chiara",
    "Sara",
    "Martina",
    "Francesca",
    "Elisa",
    "Valentina",
    "Federica",
    "Silvia",
    "Laura",
    "Elena",
  ],
  last: &[
    "Rossi", "Russo", "Ferrari", "Esposito", "Bianchi", "Romano", "Colombo", "Ricci", "Marino",
    "Greco", "Bruno", "Gallo", "Conti", "De Luca", "Costa", "Giordano", "Mancini", "Rizzo",
    "Lombardi", "Moretti",
  ],
  months: [
    "gennaio",
    "febbraio",
    "marzo",
    "aprile",
    "maggio",
    "giugno",
    "luglio",
    "agosto",
    "settembre",
    "ottobre",
    "novembre",
    "dicembre",
  ],
  cities: &[
    "Roma", "Milano", "Napoli", "Torino", "Palermo", "Genova", "Bologna", "Firenze", "Bari",
    "Catania", "Verona",
  ],
  domains: &["gmail.com", "libero.it", "virgilio.it", "hotmail.it"],
  country: "IT",
};

static PL: Names = Names {
  male: &[
    "Jakub",
    "Jan",
    "Szymon",
    "Filip",
    "Kacper",
    "Antoni",
    "Mateusz",
    "Michał",
    "Bartosz",
    "Piotr",
    "Paweł",
    "Tomasz",
    "Krzysztof",
    "Marcin",
    "Łukasz",
    "Adam",
    "Dawid",
    "Wojciech",
    "Kamil",
    "Grzegorz",
  ],
  female: &[
    "Zuzanna",
    "Julia",
    "Maja",
    "Zofia",
    "Hanna",
    "Lena",
    "Aleksandra",
    "Natalia",
    "Katarzyna",
    "Anna",
    "Magdalena",
    "Agnieszka",
    "Monika",
    "Karolina",
    "Paulina",
    "Weronika",
    "Joanna",
    "Ewa",
    "Marta",
    "Justyna",
  ],
  last: &[
    "Nowak",
    "Kowalczyk",
    "Wiśniewski",
    "Wójcik",
    "Kamiński",
    "Lewandowski",
    "Zieliński",
    "Szymański",
    "Woźniak",
    "Dąbrowski",
    "Kozłowski",
    "Jankowski",
    "Mazur",
    "Kwiatkowski",
    "Krawczyk",
    "Piotrowski",
    "Grabowski",
    "Pawłowski",
    "Michalski",
    "Król",
  ],
  months: [
    "styczeń",
    "luty",
    "marzec",
    "kwiecień",
    "maj",
    "czerwiec",
    "lipiec",
    "sierpień",
    "wrzesień",
    "październik",
    "listopad",
    "grudzień",
  ],
  cities: &[
    "Warszawa",
    "Kraków",
    "Łódź",
    "Wrocław",
    "Poznań",
    "Gdańsk",
    "Szczecin",
    "Lublin",
    "Katowice",
    "Białystok",
  ],
  domains: &["gmail.com", "wp.pl", "onet.pl", "o2.pl"],
  country: "PL",
};

static TR: Names = Names {
  male: &[
    "Mehmet", "Mustafa", "Ahmet", "Ali", "Hüseyin", "Hasan", "İbrahim", "Emre", "Burak", "Murat",
    "Can", "Yusuf", "Ömer", "Kerem", "Eren", "Mert", "Furkan", "Onur", "Serkan", "Volkan",
  ],
  female: &[
    "Zeynep", "Elif", "Ayşe", "Fatma", "Emine", "Merve", "Esra", "Büşra", "Selin", "Ece", "Defne",
    "Damla", "Gizem", "Özge", "Derya", "Burcu", "Seda", "Cansu", "İrem", "Melis",
  ],
  last: &[
    "Yılmaz",
    "Kaya",
    "Demir",
    "Şahin",
    "Çelik",
    "Yıldız",
    "Yıldırım",
    "Öztürk",
    "Aydın",
    "Özdemir",
    "Arslan",
    "Doğan",
    "Kılıç",
    "Aslan",
    "Çetin",
    "Kara",
    "Koç",
    "Kurt",
    "Özkan",
    "Şimşek",
  ],
  months: [
    "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim",
    "Kasım", "Aralık",
  ],
  cities: &[
    "İstanbul",
    "Ankara",
    "İzmir",
    "Bursa",
    "Antalya",
    "Adana",
    "Konya",
    "Gaziantep",
    "Kayseri",
    "Eskişehir",
  ],
  domains: &["gmail.com", "hotmail.com", "yandex.com", "outlook.com"],
  country: "TR",
};

fn names_for(locale: &str) -> &'static Names {
  let lang = locale
    .trim()
    .split(['-', '_'])
    .next()
    .unwrap_or("")
    .to_ascii_lowercase();
  match lang.as_str() {
    "ru" | "be" | "kk" => &RU,
    "uk" => &UK,
    "de" => &DE,
    "fr" => &FR,
    "es" => &ES,
    "pt" => &PT,
    "it" => &IT,
    "pl" => &PL,
    "tr" => &TR,
    _ => &EN,
  }
}

/// Latin letters for a login: Cyrillic transliterated, accents dropped.
pub fn latinize(text: &str) -> String {
  let mut out = String::with_capacity(text.len());
  for c in text.chars().flat_map(char::to_lowercase) {
    let mapped: &str = match c {
      'а' => "a",
      'б' => "b",
      'в' => "v",
      'г' => "g",
      'ґ' => "g",
      'д' => "d",
      'е' => "e",
      'ё' => "e",
      'є' => "ye",
      'ж' => "zh",
      'з' => "z",
      'и' => "i",
      'і' => "i",
      'ї' => "yi",
      'й' => "y",
      'к' => "k",
      'л' => "l",
      'м' => "m",
      'н' => "n",
      'о' => "o",
      'п' => "p",
      'р' => "r",
      'с' => "s",
      'т' => "t",
      'у' => "u",
      'ф' => "f",
      'х' => "kh",
      'ц' => "ts",
      'ч' => "ch",
      'ш' => "sh",
      'щ' => "shch",
      'ъ' | 'ь' => "",
      'ы' => "y",
      'э' => "e",
      'ю' => "yu",
      'я' => "ya",
      'ä' | 'æ' => "ae",
      'ö' | 'ø' => "oe",
      'ü' => "ue",
      'ß' => "ss",
      'à' | 'á' | 'â' | 'ã' | 'å' | 'ą' => "a",
      'ç' | 'ć' | 'č' => "c",
      'è' | 'é' | 'ê' | 'ë' | 'ę' => "e",
      'ì' | 'í' | 'î' | 'ï' | 'ı' => "i",
      'ł' => "l",
      'ñ' | 'ń' => "n",
      'ò' | 'ó' | 'ô' | 'õ' => "o",
      'ś' | 'š' | 'ş' => "s",
      'ù' | 'ú' | 'û' => "u",
      'ý' | 'ÿ' => "y",
      'ź' | 'ż' | 'ž' => "z",
      'ğ' => "g",
      c if c.is_ascii_alphanumeric() => {
        out.push(c);
        continue;
      }
      _ => "",
    };
    out.push_str(mapped);
  }
  out
}

/// Slavic surnames change with gender: Иванов → Иванова, Толстой →
/// Толстая, Шевчук stays, Ковальський → Ковальська, Kamiński → Kamińska.
fn feminine_surname(last: &str, names: &Names) -> String {
  let rules: &[(&str, &str)] = if std::ptr::eq(names, &RU) {
    &[
      ("ов", "ова"),
      ("ев", "ева"),
      ("ёв", "ёва"),
      ("ин", "ина"),
      ("ын", "ына"),
      ("ский", "ская"),
      ("цкий", "цкая"),
      ("ой", "ая"),
      ("ый", "ая"),
    ]
  } else if std::ptr::eq(names, &UK) {
    &[
      ("ський", "ська"),
      ("цький", "цька"),
      ("ов", "ова"),
      ("ев", "ева"),
      ("ін", "іна"),
    ]
  } else if std::ptr::eq(names, &PL) {
    &[("ski", "ska"), ("cki", "cka"), ("dzki", "dzka")]
  } else {
    &[]
  };
  for (end, female) in rules {
    if let Some(stem) = last.strip_suffix(end) {
      return format!("{stem}{female}");
    }
  }
  last.to_string()
}

#[derive(Debug, Clone)]
pub struct Identity {
  pub first_name: String,
  pub last_name: String,
  pub female: bool,
  pub birth: (i32, u32, u32),
  pub username: String,
  pub password: String,
  pub email_domain: String,
  pub city: String,
  pub country: String,
  month_name: String,
}

fn days_in(year: i32, month: u32) -> u32 {
  match month {
    2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
    2 => 28,
    4 | 6 | 9 | 11 => 30,
    _ => 31,
  }
}

/// A strong password most sign-up forms accept: 14 characters, every
/// class, symbols from the set nearly every site allows.
pub fn strong_password() -> String {
  const LOWER: &[u8] = b"abcdefghijkmnopqrstuvwxyz";
  const UPPER: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
  const DIGITS: &[u8] = b"23456789";
  const SYMBOLS: &[u8] = b"!@#$%*?";
  let mut rng = rand::rng();
  let mut chars: Vec<u8> = vec![
    UPPER[rng.random_range(0..UPPER.len())],
    DIGITS[rng.random_range(0..DIGITS.len())],
    SYMBOLS[rng.random_range(0..SYMBOLS.len())],
  ];
  let all: Vec<u8> = [LOWER, LOWER, UPPER, DIGITS].concat();
  while chars.len() < 14 {
    chars.push(all[rng.random_range(0..all.len())]);
  }
  // Shuffle, but never start with a symbol (some forms refuse that).
  for i in (1..chars.len()).rev() {
    let j = rng.random_range(0..=i);
    chars.swap(i, j);
  }
  if SYMBOLS.contains(&chars[0]) {
    let k = chars.iter().position(|c| !SYMBOLS.contains(c)).unwrap_or(0);
    chars.swap(0, k);
  }
  String::from_utf8(chars).unwrap_or_default()
}

impl Identity {
  /// A new person for `locale` ("ru-RU", "de", "en-US"...); `today` is the
  /// current (year, month, day).
  pub fn generate(locale: &str, today: (i32, u32, u32), email_domain: Option<&str>) -> Identity {
    let names = names_for(locale);
    let mut rng = rand::rng();
    let female = rng.random_bool(0.5);
    let first_list = if female { names.female } else { names.male };
    let first_name = first_list[rng.random_range(0..first_list.len())].to_string();
    let base_last = names.last[rng.random_range(0..names.last.len())];
    let last_name = if female {
      feminine_surname(base_last, names)
    } else {
      base_last.to_string()
    };
    // Mostly 20-35 years old, some up to 45.
    let age = if rng.random_bool(0.8) {
      rng.random_range(20..=35)
    } else {
      rng.random_range(36..=45)
    };
    let month = rng.random_range(1..=12u32);
    let mut year = today.0 - age;
    let mut day = rng.random_range(1..=days_in(year, month));
    // Not had this year's birthday yet: born a year earlier.
    if (month, day) > (today.1, today.2) {
      year -= 1;
      day = day.min(days_in(year, month));
    }
    let first = latinize(&first_name);
    let last = latinize(&last_name).replace(' ', "");
    let digits = match rng.random_range(0..4) {
      0 => format!("{}", year % 100),
      1 => year.to_string(),
      2 => rng.random_range(1..1000).to_string(),
      _ => format!("{:02}{:02}", day, month),
    };
    let username = match rng.random_range(0..6) {
      0 => format!("{first}.{last}{digits}"),
      1 => format!("{first}{last}{digits}"),
      2 => format!("{first}_{last}{digits}"),
      3 => format!("{}{last}{digits}", first.chars().next().unwrap_or('x')),
      4 => format!("{last}.{first}{digits}"),
      _ => format!("{first}{}{digits}", last.chars().next().unwrap_or('x')),
    };
    let email_domain = email_domain
      .map(|d| d.trim().trim_start_matches('@').to_string())
      .filter(|d| d.contains('.'))
      .unwrap_or_else(|| names.domains[rng.random_range(0..names.domains.len())].to_string());
    Identity {
      first_name,
      last_name,
      female,
      birth: (year, month, day),
      username,
      password: strong_password(),
      email_domain,
      city: names.cities[rng.random_range(0..names.cities.len())].to_string(),
      country: names.country.to_string(),
      month_name: names.months[(month - 1) as usize].to_string(),
    }
  }

  pub fn age(&self, today: (i32, u32, u32)) -> i32 {
    let (y, m, d) = self.birth;
    today.0 - y - i32::from((today.1, today.2) < (m, d))
  }

  /// The `fake.*` placeholders.
  pub fn fields(&self, today: (i32, u32, u32)) -> Vec<(&'static str, String)> {
    let (y, m, d) = self.birth;
    vec![
      ("fake.first_name", self.first_name.clone()),
      ("fake.last_name", self.last_name.clone()),
      (
        "fake.full_name",
        format!("{} {}", self.first_name, self.last_name),
      ),
      (
        "fake.gender",
        if self.female { "female" } else { "male" }.to_string(),
      ),
      (
        "fake.gender_letter",
        if self.female { "F" } else { "M" }.to_string(),
      ),
      ("fake.username", self.username.clone()),
      (
        "fake.email",
        format!("{}@{}", self.username, self.email_domain),
      ),
      ("fake.password", self.password.clone()),
      ("fake.birth_date", format!("{y:04}-{m:02}-{d:02}")),
      ("fake.birth_day", d.to_string()),
      ("fake.birth_day_2", format!("{d:02}")),
      ("fake.birth_month", m.to_string()),
      ("fake.birth_month_2", format!("{m:02}")),
      ("fake.birth_month_name", self.month_name.clone()),
      ("fake.birth_year", y.to_string()),
      ("fake.age", self.age(today).to_string()),
      ("fake.city", self.city.clone()),
      ("fake.country", self.country.clone()),
    ]
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const TODAY: (i32, u32, u32) = (2025, 6, 15);

  #[test]
  fn people_are_consistent() {
    for locale in [
      "en-US", "ru-RU", "uk", "de-DE", "fr", "es-ES", "pt-BR", "it", "pl", "tr", "ja",
    ] {
      for _ in 0..30 {
        let person = Identity::generate(locale, TODAY, None);
        let fields: std::collections::HashMap<_, _> = person.fields(TODAY).into_iter().collect();
        let age: i32 = fields["fake.age"].parse().unwrap();
        assert!((20..=45).contains(&age), "{locale} {age}");
        let username = &fields["fake.username"];
        assert!(
          username
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._".contains(c)),
          "{locale} {username}"
        );
        assert!(username.len() >= 4, "{username}");
        assert!(fields["fake.email"].starts_with(&format!("{username}@")));
        let (y, m, d) = person.birth;
        assert!(d >= 1 && d <= days_in(y, m));
        let password = &fields["fake.password"];
        assert_eq!(password.len(), 14);
        assert!(password.chars().any(|c| c.is_ascii_uppercase()));
        assert!(password.chars().any(|c| c.is_ascii_digit()));
        assert!(!"!@#$%*?".contains(password.chars().next().unwrap()));
      }
    }
  }

  #[test]
  fn russian_women_get_feminine_surnames() {
    assert_eq!(feminine_surname("Иванов", &RU), "Иванова");
    assert_eq!(feminine_surname("Никитин", &RU), "Никитина");
    assert_eq!(feminine_surname("Шевченко", &UK), "Шевченко");
    assert_eq!(feminine_surname("Ковальський", &UK), "Ковальська");
    assert_eq!(feminine_surname("Kamiński", &PL), "Kamińska");
    assert_eq!(feminine_surname("Nowak", &PL), "Nowak");
    assert_eq!(feminine_surname("Müller", &DE), "Müller");
    assert_eq!(latinize("Фёдорова"), "fedorova");
    assert_eq!(latinize("Müller"), "mueller");
    assert_eq!(latinize("Łukasz"), "lukasz");
    assert_eq!(latinize("Yılmaz"), "yilmaz");
  }

  #[test]
  fn custom_mail_domain() {
    let person = Identity::generate("en", TODAY, Some("@my-domain.com"));
    assert_eq!(person.email_domain, "my-domain.com");
    assert_eq!(
      person.age((person.birth.0 + 30, person.birth.1, person.birth.2)),
      30
    );
  }
}
