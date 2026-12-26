/**
 * Famelack's TV categories. Labels are what users see in genre filters;
 * IDs are the file names under https://data.famelack.com/tv/categories/.
 * Ordered roughly by channel count so the most useful filters come first.
 */
export const CATEGORY_DEFINITIONS = Object.freeze([
  { id: 'general', label: 'General' },
  { id: 'news', label: 'News' },
  { id: 'religious', label: 'Religious' },
  { id: 'music', label: 'Music' },
  { id: 'entertainment', label: 'Entertainment' },
  { id: 'kids', label: 'Kids' },
  { id: 'movies', label: 'Movies' },
  { id: 'sports', label: 'Sports' },
  { id: 'education', label: 'Education' },
  { id: 'culture', label: 'Culture' },
  { id: 'legislative', label: 'Legislative' },
  { id: 'series', label: 'Series' },
  { id: 'animation', label: 'Animation' },
  { id: 'shop', label: 'Shopping' },
  { id: 'documentary', label: 'Documentary' },
  { id: 'lifestyle', label: 'Lifestyle' },
  { id: 'business', label: 'Business' },
  { id: 'classic', label: 'Classic' },
  { id: 'comedy', label: 'Comedy' },
  { id: 'outdoor', label: 'Outdoor' },
  { id: 'travel', label: 'Travel' },
  { id: 'cooking', label: 'Cooking' },
  { id: 'family', label: 'Family' },
  { id: 'auto', label: 'Auto' },
  { id: 'science', label: 'Science' },
  { id: 'top-news', label: 'Top News' },
  { id: 'weather', label: 'Weather' },
  { id: 'relax', label: 'Relax' },
  { id: 'show', label: 'Show' }
]);

export const CATEGORY_IDS = new Set(CATEGORY_DEFINITIONS.map((category) => category.id));
