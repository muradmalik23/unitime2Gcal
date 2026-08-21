'use strict';

// Shared day-code mappings used by parser and calendar modules
const DAY_TO_RRULE = { M: 'MO', T: 'TU', W: 'WE', R: 'TH', F: 'FR', S: 'SA', U: 'SU' };
const DAY_TO_JS   = { M: 1,    T: 2,    W: 3,    R: 4,    F: 5,    S: 6,    U: 0    };

const TYPE_NAMES = {
  Lec: 'Lecture',  Rec: 'Recitation', Lab: 'Laboratory', Sem: 'Seminar',
  Dis: 'Discussion', Ind: 'Independent Study', Res: 'Research',
  Pra: 'Practicum', Stu: 'Studio',   Cli: 'Clinical',   Fld: 'Field Study',
};

// Purdue West Lafayette building codes → { name, address }
const PURDUE_BUILDINGS = {
  BRNG: { name: 'Beering Hall of Liberal Arts & Education',    address: '100 N University St, West Lafayette, IN 47907' },
  PHYS: { name: 'Physics Building',                            address: '525 Northwestern Ave, West Lafayette, IN 47907' },
  LWSN: { name: 'Lawson Computer Science Building',            address: '305 N University St, West Lafayette, IN 47907' },
  HEAV: { name: 'Heavilon Hall',                               address: '500 Oval Dr, West Lafayette, IN 47907' },
  STEW: { name: 'Stewart Center',                              address: '128 Memorial Mall Dr, West Lafayette, IN 47907' },
  PMU:  { name: 'Purdue Memorial Union',                       address: '101 N Grant St, West Lafayette, IN 47907' },
  KNOY: { name: 'Knoy Hall of Technology',                     address: '401 N Grant St, West Lafayette, IN 47907' },
  LILY: { name: 'Lilly Hall of Life Sciences',                 address: '915 W State St, West Lafayette, IN 47907' },
  KRAN: { name: 'Krannert Building',                           address: '403 W State St, West Lafayette, IN 47907' },
  MTHW: { name: 'Mathematical Sciences Building',              address: '150 N University St, West Lafayette, IN 47907' },
  ARMS: { name: 'Armstrong Hall of Engineering',               address: '701 W Stadium Ave, West Lafayette, IN 47907' },
  GRIS: { name: 'Grissom Hall',                                address: '1201 W State St, West Lafayette, IN 47907' },
  EE:   { name: 'Electrical Engineering Building',             address: '465 Northwestern Ave, West Lafayette, IN 47907' },
  POTR: { name: 'Potter Engineering Center',                   address: '500 Central Dr, West Lafayette, IN 47907' },
  HAMP: { name: 'Hampton Hall of Civil Engineering',           address: '550 Stadium Mall Dr, West Lafayette, IN 47907' },
  ME:   { name: 'Mechanical Engineering Building',             address: '585 Purdue Mall, West Lafayette, IN 47907' },
  MSEE: { name: 'Mechanical & Civil Engineering Building',     address: '701 W Stadium Ave, West Lafayette, IN 47907' },
  CIVL: { name: 'Civil Engineering Building',                  address: '550 Stadium Mall Dr, West Lafayette, IN 47907' },
  FRNY: { name: 'Forney Hall of Chemical Engineering',         address: '480 Stadium Mall Dr, West Lafayette, IN 47907' },
  PFND: { name: 'Pfendler Hall',                               address: '715 W State St, West Lafayette, IN 47907' },
  LSPS: { name: 'Life Sciences Pavilion',                      address: '240 S Martin Jischke Dr, West Lafayette, IN 47907' },
  MANN: { name: 'Mann Hall',                                   address: '203 S Martin Jischke Dr, West Lafayette, IN 47907' },
  RAWL: { name: 'Rawls Hall',                                  address: '100 S Grant St, West Lafayette, IN 47907' },
  HCRN: { name: 'Hicks Undergraduate Library',                 address: '504 W State St, West Lafayette, IN 47907' },
  SC:   { name: 'Stanley Coulter Hall',                        address: '201 S Grant St, West Lafayette, IN 47907' },
  WTHR: { name: 'Wetherill Laboratory of Chemistry',           address: '560 Oval Dr, West Lafayette, IN 47907' },
  UNIV: { name: 'University Hall',                             address: '2101 E Coliseum Blvd, Fort Wayne, IN 46805' },
  SMTH: { name: 'Smith Hall',                                  address: '615 W State St, West Lafayette, IN 47907' },
  JNSN: { name: 'Johnson Hall of Nursing',                     address: '502 N University St, West Lafayette, IN 47907' },
  HAAS: { name: 'Haas Hall',                                   address: '1590 Stadium Mall Dr, West Lafayette, IN 47907' },
  BCHM: { name: 'Biochemistry Building',                       address: '175 S University St, West Lafayette, IN 47907' },
  WSLR: { name: 'Whistler Hall of Agricultural Research',      address: '170 S Martin Jischke Dr, West Lafayette, IN 47907' },
  MRGN: { name: 'Nelson Hall of Food Science',                 address: '745 Agricultural Mall Dr, West Lafayette, IN 47907' },
  HANS: { name: 'Hansen Hall of Agricultural Research',        address: '170 S Martin Jischke Dr, West Lafayette, IN 47907' },
  CHAS: { name: 'Chaney-Hale Hall of Science',                 address: '150 N University St, West Lafayette, IN 47907' },
};
