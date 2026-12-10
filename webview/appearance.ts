import { useEffect, useState } from 'react';
import { appearance, onAppearance, type Appearance } from './bridge';

/** The current appearance; re-renders when the user changes it in Settings. */
export function useAppearance(): Appearance {
  const [a, setA] = useState(appearance);
  useEffect(() => onAppearance(setA), []);
  return a;
}

/** What the user calls the Chief of Staff. */
export const useCosName = () => useAppearance().cosName;
