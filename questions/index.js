// «لخبطة» — question bank index. One JSON file per category (see docs/QUESTIONS.md).
import capitals from './capitals.json' with { type: 'json' };
import countries from './countries.json' with { type: 'json' };
import football from './football.json' with { type: 'json' };
import animals from './animals.json' with { type: 'json' };
import food from './food.json' with { type: 'json' };
import body from './body.json' with { type: 'json' };
import science from './science.json' with { type: 'json' };
import space from './space.json' with { type: 'json' };
import history from './history.json' with { type: 'json' };
import arabworld from './arabworld.json' with { type: 'json' };
import language from './language.json' with { type: 'json' };
import tech from './tech.json' with { type: 'json' };
import sports from './sports.json' with { type: 'json' };
import nature from './nature.json' with { type: 'json' };
import inventions from './inventions.json' with { type: 'json' };
import electricity from './electricity.json' with { type: 'json' };
import general from './general.json' with { type: 'json' };
import opposites from './opposites.json' with { type: 'json' };
import jobs from './jobs.json' with { type: 'json' };
import kids from './kids.json' with { type: 'json' };

export const CATEGORIES = [
  capitals, countries, football, animals, food, body, science, space, history, arabworld,
  language, tech, sports, nature, inventions, electricity, general, opposites, jobs, kids,
];

export const CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
