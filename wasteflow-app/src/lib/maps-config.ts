import { Platform } from 'react-native';

/** Set EXPO_PUBLIC_GOOGLE_MAPS_KEY in EAS build env for Android release maps. */
export const GOOGLE_MAPS_API_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY?.trim() ?? '';

/** Android release APK needs a Google Maps key in the native manifest. */
export function canRenderNativeMap(): boolean {
  if (Platform.OS === 'ios') return true;
  return GOOGLE_MAPS_API_KEY.length > 0;
}
