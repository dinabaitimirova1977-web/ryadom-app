import { useState, useEffect, useRef, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  Alert,
  ScrollView,
  Modal,
  Linking,
  Platform,
} from "react-native";

import * as Location from 'expo-location';
import { WebView } from 'react-native-webview';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as WebBrowser from 'expo-web-browser';
import * as ExpoLinking from 'expo-linking';
import * as AppleAuthentication from 'expo-apple-authentication';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

WebBrowser.maybeCompleteAuthSession();

const API_URL = 'https://89-126-195-224.sslip.io';
const SEARCH_RADIUS_KM = 30; // весь Атырау

// Кнопка «Стать партнёром», цена и оплата есть только в APK для кафе (канал apk-partners).
// В App Store, Google Play и APK для всех их нет. В Expo Go (Snack) видно для проверки.
const IS_EXPO_GO = Constants.executionEnvironment === 'storeClient';
const IS_APK = Updates.channel === 'apk-partners' || IS_EXPO_GO;
const KASPI_PAY_URL = 'https://pay.kaspi.kz/pay/y0lpmrri';
const PARTNER_PRICE = '25 000 ₸';

// ===== Пропуск (токен) =====
// Сервер выдаёт пропуск при входе через Google или Apple.
// Приложение прикладывает его к каждому запросу, чтобы никто не мог действовать от чужого имени.
let authToken = null;
let onAuthExpired = null; // вызывается, если сервер попросил войти заново

const apiFetch = async (path, options = {}) => {
  const headers = { ...(options.headers || {}) };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const res = await fetch(`${API_URL}${path}`, { ...options, headers });
  if (res.status === 401 && onAuthExpired) onAuthExpired();
  return res;
};

// Понятный текст ошибки входа (в том числе для заблокированных)
const loginErrorText = (data, fallback) => {
  const err = String((data && data.error) || '');
  if ((data && data.code === 'BLOCKED') || /BLOCKED/i.test(err)) {
    return 'Этот аккаунт заблокирован за нарушение правил «Рядом». Если это ошибка, напишите в поддержку.';
  }
  return err || fallback;
};

// ===== Связь по телефону =====
const phoneDigits = (phone) => String(phone || '').replace(/\D/g, '');
// Код места от карт вида «4VJ9+RMR» — не адрес, такое не показываем
const isPlusCode = (s) => /^[23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,3}/i.test(String(s || '').trim());

const openWhatsApp = (phone, adTitle) => {
  const text = adTitle
    ? `Здравствуйте! Пишу из приложения «Рядом» по объявлению: «${adTitle}»`
    : 'Здравствуйте! Пишу из приложения «Рядом»';
  Linking.openURL(`https://wa.me/${phoneDigits(phone)}?text=${encodeURIComponent(text)}`);
};

const callPhone = (phone) => {
  Linking.openURL(`tel:+${phoneDigits(phone)}`);
};

// Синяя точка «Вы здесь» для карт Leaflet
const myDotJs = (lat, lng) =>
  `L.circleMarker([${lat},${lng}],{radius:8,color:'#fff',weight:3,fillColor:'#1E88E5',fillOpacity:1}).addTo(map)`;

export default function App() {
  const [step, setStep] = useState('phone'); // phone (экран входа), role, createRequest, browseRequests
  const [loading, setLoading] = useState(false);
  const [userId, setUserId] = useState(null);
  const [userName, setUserName] = useState('');
  const [appleAvailable, setAppleAvailable] = useState(false);
    
  const [category, setCategory] = useState('food');
  const [requestType, setRequestType] = useState('need');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState('');

  const [requests, setRequests] = useState([]);
  const [offers, setOffers] = useState([]);
  const [respondedIds, setRespondedIds] = useState([]);
  const [contacts, setContacts] = useState({}); // requestId -> { name, phone, title }
  const [contact, setContact] = useState(null); // открытое окно «Связаться»
  const [myRequests, setMyRequests] = useState([]);
  const [userLat, setUserLat] = useState(47.1164);
  const [userLng, setUserLng] = useState(51.9126);
  const [mapVisible, setMapVisible] = useState(false);
  const [pickerCenter, setPickerCenter] = useState({ lat: 47.1164, lng: 51.9126 });
  const [browseViewMode, setBrowseViewMode] = useState('list');
  const [mapCategoryFilter, setMapCategoryFilter] = useState('all');
  const [browseCenter, setBrowseCenter] = useState({ lat: 47.1164, lng: 51.9126 });
  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [reviewRequestId, setReviewRequestId] = useState(null);
  const [reviewToUserId, setReviewToUserId] = useState(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [profileVisible, setProfileVisible] = useState(false);
  const [myProfile, setMyProfile] = useState(null);
  const [nameInput, setNameInput] = useState('');
  const [profileData, setProfileData] = useState(null);
  const [profileReviews, setProfileReviews] = useState([]);
  const [helperPick, setHelperPick] = useState(null); // запрос, для которого выбираем «Кто вам помог?»
    const [mapFull, setMapFull] = useState(false);
  const fullMapRef = useRef(null);
  // Куда ведёт верхняя кнопка «Назад» с каждого экрана
  const BACK_TO = { neederChoice: 'role', createRequest: 'role', myRequests: 'createRequest', browseRequests: 'role', partner: 'role', browseOffers: 'neederChoice' };
  const goBack = () => setStep(BACK_TO[step] || 'role');
  const [venueVisible, setVenueVisible] = useState(false);
  const [cafesOnly, setCafesOnly] = useState(false);
  const [venueData, setVenueData] = useState(null);
  const [partnerInfo, setPartnerInfo] = useState(null);
  const [partnerStatus, setPartnerStatus] = useState('none');
  const [venueName, setVenueName] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  const [venueHours, setVenueHours] = useState('');
  const [venuePhone, setVenuePhone] = useState('');

  // Телефон для связи
  const [userPhone, setUserPhone] = useState(null);
  const [phoneModalVisible, setPhoneModalVisible] = useState(false);
  const [phoneInput, setPhoneInput] = useState('+7');
  const userPhoneRef = useRef(null);
  const pendingActionRef = useRef(null);

  // Карты
  const pickerMapRef = useRef(null);
  const browseMapRef = useRef(null);

  const rememberPhone = (phone) => {
    userPhoneRef.current = phone || null;
    setUserPhone(phone || null);
  };

  const fetchUserPhone = async (id) => {
    try {
      const res = await apiFetch(`/api/requests/phone/${id}`);
      const data = await res.json();
      rememberPhone(data.phone);
    } catch (e) {
      console.log('Phone fetch error:', e.message);
    }
  };

  // Выйти из аккаунта на этом телефоне (данные на сервере не трогаем)
  const clearSession = async () => {
    authToken = null;
    await AsyncStorage.multiRemove(['userId', 'userName', 'authToken']);
    setUserId(null);
    setUserName('');
    rememberPhone(null);
    setStep('phone');
  };

  // Если сервер ответил «войдите заново» — возвращаем на экран входа
  useEffect(() => {
    onAuthExpired = () => {
      clearSession();
    };
    return () => {
      onAuthExpired = null;
    };
  }, []);

  useEffect(() => {
    const loadSavedUser = async () => {
      const savedId = await AsyncStorage.getItem('userId');
      const savedName = await AsyncStorage.getItem('userName');
      const savedToken = await AsyncStorage.getItem('authToken');
      if (savedId && savedToken) {
        authToken = savedToken;
        setUserId(savedId);
        setUserName(savedName || 'Пользователь');
        setStep('role');
        fetchUserPhone(savedId);
      } else if (savedId) {
        // Вход был сделан в старой версии, без пропуска — просим войти заново один раз
        await AsyncStorage.multiRemove(['userId', 'userName']);
      }
    };
    loadSavedUser();
  }, []);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync()
        .then(setAppleAvailable)
        .catch(() => setAppleAvailable(false));
    }
  }, []);

  // Общий шаг после входа через Google или Apple
  const saveUser = async (user, token) => {
    const name = user.name || 'Пользователь';
    authToken = token || null;
    setUserId(user.id);
    setUserName(name);
    rememberPhone(user.phone);
    await AsyncStorage.setItem('userId', String(user.id));
    await AsyncStorage.setItem('userName', name);
    if (token) await AsyncStorage.setItem('authToken', token);
    setStep('role');
    fetchUserPhone(user.id);
  };

  const loginWithGoogle = async () => {
    setLoading(true);
    try {
      const redirectUrl = 'ryadom://auth';
      const startUrl = `${API_URL}/api/auth/google/start?redirect=${encodeURIComponent(redirectUrl)}`;
      const result = await WebBrowser.openAuthSessionAsync(startUrl, redirectUrl);

      if (result.type !== 'success' || !result.url) {
        setLoading(false);
        return; // пользователь закрыл окно
      }

      const { queryParams } = ExpoLinking.parse(result.url);
      const authCode = queryParams && queryParams.code;
      if (!authCode) {
        Alert.alert('Ошибка', 'Google не вернул код входа. Попробуйте ещё раз.');
        setLoading(false);
        return;
      }

      const res = await apiFetch('/api/auth/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: authCode }),
      });
      const data = await res.json();
      if (data.success && data.user) {
        await saveUser(data.user, data.token);
      } else {
        Alert.alert('Не удалось войти', loginErrorText(data, 'Не удалось войти через Google'));
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const loginWithApple = async () => {
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      setLoading(true);
      const fullName = [
        credential.fullName?.givenName,
        credential.fullName?.familyName,
      ]
        .filter(Boolean)
        .join(' ');

      const res = await apiFetch('/api/auth/apple', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identityToken: credential.identityToken,
          authorizationCode: credential.authorizationCode,
          fullName,
        }),
      });
      const data = await res.json();
      if (data.success && data.user) {
        await saveUser(data.user, data.token);
      } else {
        Alert.alert('Не удалось войти', loginErrorText(data, 'Не удалось войти через Apple'));
      }
    } catch (e) {
      if (e.code !== 'ERR_REQUEST_CANCELED') {
        Alert.alert('Ошибка', e.message);
      }
    }
    setLoading(false);
  };

  // ===== Телефон для связи =====

  // Открыть окно ввода номера. После сохранения выполнится action (если передан).
  const askPhone = (action) => {
    pendingActionRef.current = action || null;
    setPhoneInput(userPhoneRef.current || '+7');
    setPhoneModalVisible(true);
  };

  const savePhone = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/requests/set-phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, phone: phoneInput }),
      });
      const data = await res.json();
      if (data.success) {
        rememberPhone(data.phone);
        setPhoneModalVisible(false);
        setLoading(false);
        const next = pendingActionRef.current;
        pendingActionRef.current = null;
        if (next) next();
        return;
      }
      Alert.alert('Ошибка', data.error || 'Не удалось сохранить номер');
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  // Профиль другого пользователя: район, уровень доверия, рейтинг, отзывы. Телефона здесь нет.
  const openProfile = async (targetUserId) => {
    if (!targetUserId) return;
    try {
      let p = null;
      const resProfile = await apiFetch(`/api/users/${targetUserId}/profile`);
      if (resProfile.ok) {
        const dataProfile = await resProfile.json();
        p = dataProfile.profile || dataProfile.user || dataProfile;
      } else {
        const resUser = await apiFetch(`/api/users/${targetUserId}`);
        const dataUser = await resUser.json();
        p = dataUser.user || null;
      }
      let reviews = [];
      try {
        const resReviews = await apiFetch(`/api/requests/reviews/${targetUserId}`);
        const dataReviews = await resReviews.json();
        reviews = dataReviews.reviews || [];
      } catch (e) {}
      setProfileData(p);
      setProfileReviews(reviews);
      setProfileVisible(true);
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
  };

  // ===== Мой профиль =====
  const DISTRICTS = ['Самал', 'Нурсая', 'Авангард', 'Жилгородок', 'Химпоселок', 'Привокзальный', 'Балыкшы', 'Береке', 'Акжайык', 'Ракуша'];

  const trustLevel = (helped, rating) => {
    if (helped >= 5 && rating >= 4.5) return { label: 'Надёжный сосед', icon: '🏅', color: '#2E7D32' };
    if (helped >= 1) return { label: 'Сосед', icon: '🏡', color: '#1565C0' };
    return { label: 'Новичок', icon: '🌱', color: '#777' };
  };

  const loadMyProfile = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/users/${userId}/profile`);
      const data = await res.json();
      const p = data.profile || data.user || data;
      setMyProfile(p);
      setNameInput(p.name || '');
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const openMyProfile = () => {
    setMyProfile(null);
    setStep('myProfile');
    loadMyProfile();
  };

  const saveProfile = async (changes) => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (changes.name) {
          setUserName(changes.name);
          await AsyncStorage.setItem('userName', changes.name);
        }
        await loadMyProfile();
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось сохранить');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const donate = () => {
    Linking.openURL('https://dinabaitimirova1977-web.github.io/ryadom-app/support.html');
  };
  const logout = async () => {
    await clearSession();
  };
  const deleteAccount = () => {
    Alert.alert(
      'Удалить аккаунт?',
      'Все ваши запросы, отклики и отзывы будут удалены. Если хотите просто выйти, нажмите «Выйти».',
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Да, удалить',
          style: 'destructive',
          onPress: () => Alert.alert(
            'Точно удалить?',
            'Это последний шаг. Вернуть аккаунт будет нельзя.',
            [
              { text: 'Нет, оставить', style: 'cancel' },
              {
                text: 'Удалить навсегда',
                style: 'destructive',
                onPress: async () => {
            try {
              const res = await apiFetch(`/api/users/${userId}`, { method: 'DELETE' });
              if (res.ok) {
                authToken = null;
                await AsyncStorage.clear();
                setUserId(null);
                rememberPhone(null);
                setStep('phone');
                Alert.alert('Готово', 'Аккаунт удалён');
              } else {
                Alert.alert('Ошибка', 'Не удалось удалить аккаунт');
              }
            } catch (e) {
              Alert.alert('Ошибка сети', e.message);
            }
                },
              },
            ]
          ),
        },
      ]
    );
  };

  // ===== Местоположение =====

  // Возвращает { lat, lng } или null, если доступа нет
  const getUserLocation = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Геолокация',
          'Без доступа к геолокации будут показаны примерные координаты (Атырау). Место можно отметить на карте вручную.'
        );
        return null;
      }
      const loc = await Location.getCurrentPositionAsync({});
      const { latitude, longitude } = loc.coords;
      setUserLat(latitude);
      setUserLng(longitude);
      return { lat: latitude, lng: longitude };
    } catch (e) {
      console.log('Location error:', e.message);
      return null;
    }
  };

  // Микрорайон и улица по точке на карте (номер дома не берём)
  const lookupAddress = async (lat, lng) => {
    try {
      const results = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng });
      const a = results && results[0];
      if (!a) return;
            const parts = [a.district, a.street || a.name].filter((p) => p && !isPlusCode(p));
      const text = [...new Set(parts)].join(', ');
      if (text) setAddress(text);
    } catch (e) {
      console.log('Reverse geocode error:', e.message);
    }
  };

  const openPicker = () => {
    setPickerCenter({ lat: userLat, lng: userLng });
    setMapVisible(true);
  };

  // ➤ в окне выбора места: поставить булавку туда, где я сейчас
  const pickerGoToMe = async () => {
    const c = await getUserLocation();
    if (c && pickerMapRef.current) {
      pickerMapRef.current.injectJavaScript(`goTo(${c.lat},${c.lng});true;`);
    }
  };

  // ➤ на карте объявлений: вернуть карту ко мне
  const browseGoToMe = async () => {
    const c = await getUserLocation();
    if (c && browseMapRef.current) {
      browseMapRef.current.injectJavaScript(`goTo(${c.lat},${c.lng});true;`);
    }
  };

  const closePicker = () => {
    setMapVisible(false);
    if (step === 'createRequest') lookupAddress(userLat, userLng);
  };

  // ===== Объявления =====

  const openCreateRequest = async (type) => {
    setRequestType(type);
    setCategory('food');
    setTitle('');
    setDescription('');
    setAddress('');
    setStep('createRequest');
    const c = await getUserLocation();
    if (c) lookupAddress(c.lat, c.lng);
  };

  const selectRole = async (selectedRole) => {
    if (selectedRole === 'needer') {
      setStep('neederChoice');
    } else {
      setStep('browseRequests');
      const c = await getUserLocation();
      loadRequests(c);
    }
  };

  const openOffers = async (onlyCafes) => {
    setCafesOnly(onlyCafes);
    setStep('browseOffers');
    const c = await getUserLocation();
    loadOffers(c);
  };

  const createRequest = async () => {
    if (!title) {
      Alert.alert('Ошибка', 'Введите заголовок запроса');
      return;
    }
    if (!userPhoneRef.current) {
      askPhone(createRequest);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          category,
          title,
          description,
          address: address.trim(),
          lat: userLat,
          lng: userLng,
          type: requestType,
        }),
      });
      const data = await res.json();
      if (data.success) {
        Alert.alert('Готово!', 'Ваш запрос опубликован');
        setTitle('');
        setDescription('');
        setAddress('');
        setStep('role');
      } else if (data.code === 'PHONE_REQUIRED') {
        setLoading(false);
        askPhone(createRequest);
        return;
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось создать запрос');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const loadRequests = async (coords) => {
    const lat = coords && coords.lat ? coords.lat : userLat;
    const lng = coords && coords.lng ? coords.lng : userLng;
    setLoading(true);
    try {
      const res = await apiFetch(
        `/api/requests?lat=${lat}&lng=${lng}&type=need&radius=${SEARCH_RADIUS_KM}`
      );
      const data = await res.json();
      setRequests(data.requests || []);
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };
  const loadOffers = async (coords) => {
    const lat = coords && coords.lat ? coords.lat : userLat;
    const lng = coords && coords.lng ? coords.lng : userLng;
    setLoading(true);
    try {
      const res = await apiFetch(
        `/api/requests?lat=${lat}&lng=${lng}&type=offer&radius=${SEARCH_RADIUS_KM}`
      );
      const data = await res.json();
      setOffers(data.requests || []);
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };
  const loadMyRequests = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/requests/my/${userId}`);
      const data = await res.json();
      setMyRequests(data.requests || []);
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

    // Отклики и номера соседей запоминаем на телефоне:
  // после перезапуска нельзя откликнуться второй раз, и «Связаться» остаётся
  const savedLoadedRef = useRef(false);
  useEffect(() => {
    if (!userId) return;
    savedLoadedRef.current = false;
    Promise.all([
      AsyncStorage.getItem(`respondedIds_${userId}`),
      AsyncStorage.getItem(`contacts_${userId}`),
    ])
      .then(([ids, cts]) => {
        setRespondedIds(ids ? JSON.parse(ids) : []);
        setContacts(cts ? JSON.parse(cts) : {});
      })
      .catch(() => {})
      .finally(() => { savedLoadedRef.current = true; });
  }, [userId]);

  useEffect(() => {
    if (!userId || !savedLoadedRef.current) return;
    AsyncStorage.setItem(`respondedIds_${userId}`, JSON.stringify(respondedIds)).catch(() => {});
    AsyncStorage.setItem(`contacts_${userId}`, JSON.stringify(contacts)).catch(() => {});
  }, [respondedIds, contacts, userId]);

  const isMine = (item) => String(item.user_id) === String(userId);

  const respondToRequest = async (requestId, adTitle, ownerId) => {
    if (ownerId != null && String(ownerId) === String(userId)) {
      Alert.alert('Это ваше объявление', 'На своё объявление откликнуться нельзя.');
      return;
    }
    if (respondedIds.includes(requestId)) {
      Alert.alert('Вы уже откликнулись', 'Повторно откликаться не нужно — сосед уже видит ваш отклик.');
      return;
    }
    if (!userPhoneRef.current) {
      askPhone(() => respondToRequest(requestId, adTitle, ownerId));
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch(`/api/requests/${requestId}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ helper_id: userId }),
      });
      const data = await res.json();
      if (data.success) {
        const info = {
          name: data.requester?.name || 'сосед',
          phone: data.requester?.phone || null,
          title: adTitle || '',
        };
        // Функциональные обновления: прежние отклики не теряются,
        // даже если отклик продолжился после ввода номера
        setContacts((prev) => ({ ...prev, [requestId]: info }));
        setRespondedIds((prev) => (prev.includes(requestId) ? prev : [...prev, requestId]));
        setContact(info);
      } else if (data.code === 'PHONE_REQUIRED') {
        setLoading(false);
        askPhone(() => respondToRequest(requestId, adTitle, ownerId));
        return;
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось откликнуться');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const openReview = (requestId, toUserId) => {
    if (!toUserId || String(toUserId) === String(userId)) return; // отзыв самому себе не оставляем
    setReviewRequestId(requestId);
    setReviewToUserId(toUserId);
    setReviewRating(5);
    setReviewComment('');
    setReviewModalVisible(true);
  };

  // Завершить запрос. Отзыв открывается, только если известно, кого оценивать.
  const completeRequest = async (requestId, toUserId) => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/requests/${requestId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId }),
      });
      const data = await res.json();
      if (data.success) {
        openReview(requestId, toUserId);
        loadMyRequests();
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось завершить заявку');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };
  // «Кто вам помог?» — выбран человек из откликнувшихся
  const chooseHelper = async (request, helperId) => {
    setHelperPick(null);
    setLoading(true);
    try {
      const res = await apiFetch(`/api/requests/${request.id}/helper`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, helper_id: helperId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success !== false) {
        loadMyRequests();
        setLoading(false);
        openReview(request.id, helperId);
        return;
      }
      Alert.alert('Ошибка', data.error || 'Не удалось отметить, кто помог');
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  // Кнопка «Помощь оказана» / «Отдано» в «Моих запросах»
  const finishMyRequest = (r) => {
    const unique = [];
    (r.responses || []).forEach((resp) => {
      if (resp.helper_id && !unique.some((u) => String(u.helper_id) === String(resp.helper_id))) unique.push(resp);
    });
    if (r.type === 'offer') {
      // Я отдавал(а): помощник здесь — я сам, отзыв мне оставит тот, кто взял
      Alert.alert('Отдано?', 'Отметить объявление как завершённое?', [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Да, отдано', onPress: () => completeRequest(r.id, null) },
      ]);
      return;
    }
    if (unique.length === 0) {
      Alert.alert('Помощь оказана?', 'На запрос никто не откликался в приложении. Просто завершить его?', [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Завершить', onPress: () => completeRequest(r.id, null) },
      ]);
      return;
    }
    setHelperPick({ ...r, uniqueResponses: unique });
  };

  const submitReview = async () => {
    if (!reviewToUserId) {
      setReviewModalVisible(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch(`/api/requests/${reviewRequestId}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from_user_id: userId,
          to_user_id: reviewToUserId,
          rating: reviewRating,
          comment: reviewComment,
        }),
      });
      const data = await res.json();
      if (data.success) {
        Alert.alert('Спасибо!', 'Ваш отзыв сохранён');
        setReviewModalVisible(false);
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось отправить отзыв');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  // ===== Партнёры =====
  const openVenue = async (ownerId) => {
    try {
      const res = await apiFetch(`/api/partners/by-user/${ownerId}`);
      const data = await res.json();
      if (data.partner) {
        setVenueData(data.partner);
        setVenueVisible(true);
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
  };

  const openDirections = (v) => {
    const query = v.lat && v.lng ? `${v.lat},${v.lng}` : encodeURIComponent(v.address || v.venue_name);
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${query}`);
  };

  const loadMyPartner = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/partners/my/${userId}`);
      const data = await res.json();
      setPartnerInfo(data.partner || null);
      setPartnerStatus(data.status || 'none');
      if (data.partner) {
        setVenueName(data.partner.venue_name || '');
        setVenueAddress(data.partner.address || '');
        setVenueHours(data.partner.hours || '');
        setVenuePhone(data.partner.phone || '');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const applyPartner = async () => {
    if (!venueName.trim() || !venueAddress.trim()) {
      Alert.alert('Ошибка', 'Укажите название и адрес заведения');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/partners/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userId,
          venue_name: venueName.trim(),
          address: venueAddress.trim(),
          hours: venueHours.trim(),
          phone: venuePhone.trim(),
          lat: userLat,
          lng: userLng,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setPartnerInfo(data.partner);
        setPartnerStatus('pending');
        Alert.alert('Заявка отправлена', 'Мы проверим её и подключим вас в течение дня.');
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось отправить заявку');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
    setLoading(false);
  };

  const payPartner = () => {
    Alert.alert(
      'Оплата через Kaspi',
      `Оплатите ${PARTNER_PRICE} и в комментарии к платежу укажите название заведения. Статус продлится в течение дня после оплаты.`,
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Перейти к оплате', onPress: () => Linking.openURL(KASPI_PAY_URL) },
      ]
    );
  };

  const renderPartnerBadge = (item) =>
    item.is_partner ? (
      <TouchableOpacity onPress={() => openVenue(item.user_id)} style={styles.partnerBadge}>
        <Text style={styles.partnerBadgeText}>
          ⭐ Партнёр Рядом{item.partner_venue_name ? ` · ${item.partner_venue_name}` : ''}
        </Text>
      </TouchableOpacity>
    ) : null;

  const renderAddress = (item) =>
        item.address && !isPlusCode(item.address) ? <Text style={styles.addressText}>📍 {item.address}</Text> : null;

  // Кнопки «WhatsApp» и «Позвонить»
  const renderContactButtons = (phone, adTitle) =>
    phone ? (
      <View style={styles.contactRow}>
        <TouchableOpacity style={styles.whatsappButton} onPress={() => openWhatsApp(phone, adTitle)}>
          <Text style={styles.contactButtonText}>💬 WhatsApp</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.callButton} onPress={() => callPhone(phone)}>
          <Text style={styles.contactButtonText}>📞 Позвонить</Text>
        </TouchableOpacity>
      </View>
    ) : null;

  const sendReport = async (requestId, reason) => {
    try {
      const res = await apiFetch(`/api/requests/${requestId}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reporter_id: userId, reason: reason || '' }),
      });
      const data = await res.json();
      if (data.success) {
        Alert.alert('Спасибо', 'Жалоба отправлена, мы проверим объявление.');
      } else {
        Alert.alert('Ошибка', data.error || 'Не удалось отправить жалобу');
      }
    } catch (e) {
      Alert.alert('Ошибка сети', e.message);
    }
  };

  const confirmReport = (requestId) => {
    if (Platform.OS === 'ios') {
      Alert.prompt(
        'Пожаловаться',
        'Опишите, в чём нарушение (необязательно)',
        [
          { text: 'Отмена', style: 'cancel' },
          { text: 'Отправить', onPress: (text) => sendReport(requestId, text) },
        ],
        'plain-text'
      );
    } else {
      Alert.alert('Пожаловаться', 'Сообщить о нарушении в этом объявлении?', [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Пожаловаться', onPress: () => sendReport(requestId, '') },
      ]);
    }
  };

  // ===== HTML карт =====

  // Плитки OpenStreetMap и обязательная подпись «© OpenStreetMap»
  const OSM_TILES_JS =
    "L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a>'}).addTo(map);map.attributionControl.setPrefix(false);";

  const mapHead =
    '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" /><style>#map{height:100vh;width:100vw;margin:0;padding:0;}</style></head><body style="margin:0;padding:0;"><div id="map"></div><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><script>';

  // Карта выбора места строится один раз при открытии окна
  const pickerSource = useMemo(
    () => ({
      html: `${mapHead}
var map=L.map('map').setView([${pickerCenter.lat},${pickerCenter.lng}],15);
${OSM_TILES_JS}
var marker=L.marker([${pickerCenter.lat},${pickerCenter.lng}],{draggable:true}).addTo(map);
var me=null;
function sendCoords(lat,lng){window.ReactNativeWebView.postMessage(JSON.stringify({lat:lat,lng:lng}));}
function goTo(lat,lng){map.setView([lat,lng],16);marker.setLatLng([lat,lng]);if(me){me.setLatLng([lat,lng]);}else{me=L.circleMarker([lat,lng],{radius:8,color:'#fff',weight:3,fillColor:'#1E88E5',fillOpacity:1}).addTo(map);}sendCoords(lat,lng);}
marker.on('dragend',function(e){var pos=marker.getLatLng();sendCoords(pos.lat,pos.lng);});
map.on('click',function(e){marker.setLatLng(e.latlng);sendCoords(e.latlng.lat,e.latlng.lng);});
</script></body></html>`,
    }),
    [pickerCenter]
  );

  // Карта объявлений строится один раз при переключении на «Карта».
  // Фильтр и ➤ меняют только булавки и положение, без перезагрузки страницы.
  const browseSource = useMemo(
    () => ({
      html: `${mapHead}
var map=L.map('map').setView([${browseCenter.lat},${browseCenter.lng}],13);
${OSM_TILES_JS}
var me=${myDotJs(browseCenter.lat, browseCenter.lng)}.bindPopup('Вы здесь');
var pins=L.layerGroup().addTo(map);
function goTo(lat,lng){map.setView([lat,lng],15);me.setLatLng([lat,lng]);}
function setPins(list){pins.clearLayers();list.forEach(function(p){L.marker([p.lat,p.lng]).addTo(pins).bindPopup(p.label);});}
</script></body></html>`,
    }),
    [browseCenter]
  );

  const mapPins = requests
    .filter((r) => mapCategoryFilter === 'all' || r.category === mapCategoryFilter)
    .filter((r) => r.lat != null && r.lng != null)
    .map((r) => ({
      lat: Number(r.lat),
      lng: Number(r.lng),
      label: r.title + (r.address ? ' — ' + r.address : ''),
    }));

  const pushPinsToMap = () => {
    if (browseMapRef.current) {
      browseMapRef.current.injectJavaScript(
        `if(window.setPins){setPins(${JSON.stringify(mapPins)});}true;`
      );
    }
  };

  // Обновляем булавки при смене фильтра или списка объявлений
  useEffect(() => {
    if (browseViewMode === 'map') pushPinsToMap();
  }, [requests, mapCategoryFilter, browseViewMode]);

  return (
    <View style={styles.container}>
          {!['phone', 'role', 'myProfile'].includes(step) && (
        <TouchableOpacity style={styles.topBack} onPress={goBack}>
          <Text style={styles.backButtonText}>← Назад</Text>
        </TouchableOpacity>
      )}
      <Text style={styles.title}>Рядом</Text>
      <Text style={styles.subtitle}>Помогаем соседям</Text>

      {step === 'phone' && (
        <>
          <TouchableOpacity
            style={styles.googleButton}
            onPress={loginWithGoogle}
            disabled={loading}>
            <Text style={styles.googleButtonText}>
              {loading ? 'Вход...' : 'Войти через Google'}
            </Text>
          </TouchableOpacity>

          {appleAvailable && (
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
              buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
              cornerRadius={8}
              style={styles.appleButton}
              onPress={loginWithApple}
            />
          )}
        </>
      )}

      {step === 'role' && (
        <>
          <TouchableOpacity style={styles.profileChip} onPress={openMyProfile}>
            <View style={styles.avatarSmall}>
              <Text style={styles.avatarSmallText}>{(userName || '?').trim().charAt(0).toUpperCase()}</Text>
            </View>
            <Text style={styles.profileChipText}>Мой профиль</Text>
          </TouchableOpacity>
          <Text style={styles.welcome}>Добро пожаловать, {userName}!</Text>
          <Text style={styles.question}>Кто вы?</Text>

          <TouchableOpacity
            style={styles.roleButton}
            onPress={() => selectRole('needer')}>
            <Text style={styles.roleButtonText}>🙋 Нуждающийся</Text>
            <Text style={styles.roleButtonSubtext}>Мне нужна помощь</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.roleButton}
            onPress={() => selectRole('helper')}>
            <Text style={styles.roleButtonText}>🤝 Помогающий</Text>
            <Text style={styles.roleButtonSubtext}>Хочу помочь соседям</Text>
          </TouchableOpacity>
          {IS_APK && (
            <TouchableOpacity
              style={styles.roleButton}
              onPress={() => {
                loadMyPartner();
                setStep('partner');
              }}>
              <Text style={styles.roleButtonText}>🏪 Для кафе и ресторанов</Text>
              <Text style={styles.roleButtonSubtext}>Стать партнёром Рядом</Text>
            </TouchableOpacity>
          )}

          {!userPhone && (
            <TouchableOpacity style={styles.linkButton} onPress={() => askPhone(null)}>
              <Text style={styles.linkButtonText}>📞 Указать номер для связи</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.donateButton} onPress={donate}>
            <Text style={styles.donateButtonText}>💛 Помощь проекту</Text>
          </TouchableOpacity>
        </>
      )}

      {step === 'neederChoice' && (
        <>
          <Text style={styles.question}>Что вы хотите сделать?</Text>

          <TouchableOpacity
            style={styles.roleButton}
            onPress={() => openCreateRequest('need')}>
            <Text style={styles.roleButtonText}>🙋 Мне нужна помощь</Text>
            <Text style={styles.roleButtonSubtext}>Создать запрос о помощи</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.roleButton, styles.cafesButton]}
            onPress={() => openOffers(true)}>
            <Text style={styles.roleButtonText}>🍽 Кафе рядом раздают еду</Text>
            <Text style={styles.roleButtonSubtext}>Бесплатная еда от кафе-партнёров</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.roleButton}
            onPress={() => openOffers(false)}>
            <Text style={styles.roleButtonText}>🎁 Посмотреть, что предлагают</Text>
            <Text style={styles.roleButtonSubtext}>Взять то, что отдают соседи</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.backButton}
            onPress={() => setStep('role')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </>
      )}

      {step === 'createRequest' && (
        <ScrollView style={{ width: '100%' }}>
          <Text style={styles.question}>
            {requestType === 'offer' ? 'Что вы готовы отдать?' : 'Что вам нужно?'}
          </Text>

          <View style={styles.categoryRow}>
            <TouchableOpacity
              style={[
                styles.categoryButton,
                category === 'food' && styles.categoryButtonSelected,
              ]}
              onPress={() => setCategory('food')}>
              <Text style={styles.categoryButtonText}>🍲 Еда</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.categoryButton,
                category === 'clothing' && styles.categoryButtonSelected,
              ]}
              onPress={() => setCategory('clothing')}>
              <Text style={styles.categoryButtonText}>👕 Одежда</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.safetyBox}>
            <Text style={styles.safetyText}>
              🤝 Помощь в «Рядом» всегда бесплатна. Не просите и не переводите деньги, не вносите «предоплату за доставку».
            </Text>
          </View>
          {category === 'food' && (
            <Text style={styles.expiryHint}>
              ⏱ Объявления о еде автоматически скрываются через 24 часа
            </Text>
          )}

                    <Text style={styles.fieldLabel}>{requestType === 'offer' ? 'Что отдаёте' : 'Что нужно'}</Text>
          <TextInput
            style={styles.input}
            placeholder={requestType === 'offer' ? 'Например: детская куртка' : 'Например: продукты на неделю'}
            value={title}
            onChangeText={setTitle}
          />
          <Text style={styles.fieldLabel}>Подробности</Text>
          <TextInput
            style={[styles.input, { height: 80 }]}
            placeholder="Необязательно"
            value={description}
            onChangeText={setDescription}
            multiline
          />
          <Text style={styles.fieldLabel}>Где</Text>
          <TextInput
            style={[styles.input, { marginBottom: 4 }]}
            placeholder="Микрорайон и улица, например: Нурсая, ул. Сатпаева"
            value={address}
            onChangeText={setAddress}
          />
          <Text style={styles.fieldHint}>
            Видно всем. Номер дома не пишите — договоритесь о встрече по телефону.
          </Text>

          <TouchableOpacity style={styles.mapButton} onPress={openPicker}>
            <Text style={styles.mapButtonText}>📍 Уточнить место на карте</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.button, { marginTop: 16 }]}
            onPress={createRequest}
            disabled={loading}>
            <Text style={styles.buttonText}>
              {loading ? 'Публикация...' : 'Опубликовать'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.linkButton}
            onPress={() => {
              loadMyRequests();
              setStep('myRequests');
            }}>
            <Text style={styles.linkButtonText}>📋 Мои запросы</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.backButton}
            onPress={() => setStep('role')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {/* Выбор места на карте */}
      <Modal visible={mapVisible} animationType="slide">
        <View style={{ flex: 1 }}>
          <Text style={styles.mapHint}>
            Передвиньте булавку или нажмите ➤, чтобы отметить, где вы сейчас
          </Text>
          <View style={{ flex: 1 }}>
            <WebView
              ref={pickerMapRef}
              style={{ flex: 1 }}
              source={pickerSource}
              onMessage={(event) => {
                const data = JSON.parse(event.nativeEvent.data);
                setUserLat(data.lat);
                setUserLng(data.lng);
              }}
            />
            <TouchableOpacity style={styles.locateButton} onPress={pickerGoToMe}>
              <Text style={styles.locateButtonText}>➤</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={[styles.button, { margin: 16, width: undefined }]} onPress={closePicker}>
            <Text style={styles.buttonText}>Готово</Text>
          </TouchableOpacity>
        </View>
      </Modal>

      {/* Карта объявлений на весь экран */}
      <Modal visible={mapFull} animationType="slide">
        <View style={{ flex: 1 }}>
          <WebView
            ref={fullMapRef}
                        style={{ flex: 1, marginTop: 50 }}
            source={browseSource}
            onLoadEnd={() => fullMapRef.current && fullMapRef.current.injectJavaScript(`if(window.setPins){setPins(${JSON.stringify(mapPins)});}true;`)}
          />
          <TouchableOpacity style={styles.closeMapButton} onPress={() => setMapFull(false)}>
            <Text style={styles.closeMapText}>✕ Закрыть</Text>
          </TouchableOpacity>
        </View>
      </Modal>
      {/* Номер телефона для связи */}
      <Modal visible={phoneModalVisible} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={[styles.welcome, { textAlign: 'left' }]}>Номер для связи</Text>
            <Text style={styles.requestDesc}>
              Номер увидит только тот, с кем вы договоритесь о помощи. Лучше указать номер с WhatsApp.
            </Text>
            <TextInput
              style={[styles.input, { marginTop: 8 }]}
              placeholder="+7 7XX XXX XX XX"
              value={phoneInput}
              onChangeText={setPhoneInput}
              keyboardType="phone-pad"
              autoFocus
            />
            <TouchableOpacity style={styles.button} onPress={savePhone} disabled={loading}>
              <Text style={styles.buttonText}>{loading ? 'Сохранение...' : 'Сохранить'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ marginTop: 12, alignItems: 'center' }}
              onPress={() => {
                pendingActionRef.current = null;
                setPhoneModalVisible(false);
              }}>
              <Text style={{ color: '#999' }}>Отмена</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Связаться после отклика */}
      <Modal visible={!!contact} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            {contact && (
              <>
                <Text style={[styles.welcome, { textAlign: 'left' }]}>Вы откликнулись!</Text>
                {contact.phone ? (
                  <>
                    <Text style={styles.requestDesc}>
                      Договоритесь с {contact.name} о встрече:
                    </Text>
                    {renderContactButtons(contact.phone, contact.title)}
                  </>
                ) : (
                  <Text style={styles.requestDesc}>
                    {contact.name} ещё не указал номер. Он увидит ваш отклик в «Моих запросах» и свяжется с вами сам.
                  </Text>
                )}
                <View style={[styles.safetyBox, { marginTop: 14, marginBottom: 0 }]}>
                  <Text style={styles.safetyText}>
                    🛡 Встречайтесь днём в людных местах. Помощь в «Рядом» всегда бесплатна — не переводите и не просите деньги.
                  </Text>
                </View>
              </>
            )}
            <TouchableOpacity
              style={{ marginTop: 14, alignItems: 'center' }}
              onPress={() => setContact(null)}>
              <Text style={{ color: '#999' }}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={reviewModalVisible} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.question}>Оцените помощь</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'center', marginVertical: 16 }}>
              {[1, 2, 3, 4, 5].map((star) => (
                <TouchableOpacity key={star} onPress={() => setReviewRating(star)}>
                  <Text style={{ fontSize: 32, marginHorizontal: 4 }}>
                    {star <= reviewRating ? '⭐' : '☆'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.input}
              placeholder="Комментарий (необязательно)"
              value={reviewComment}
              onChangeText={setReviewComment}
              multiline
            />
            <TouchableOpacity
              style={styles.button}
              onPress={submitReview}
              disabled={loading}>
              <Text style={styles.buttonText}>Отправить отзыв</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ marginTop: 12, alignItems: 'center' }}
              onPress={() => setReviewModalVisible(false)}>
              <Text style={{ color: '#999' }}>Пропустить</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Кто вам помог? */}
      <Modal visible={!!helperPick} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '80%' }]}>
            {helperPick && (
              <>
                <Text style={[styles.welcome, { textAlign: 'left' }]}>Кто вам помог?</Text>
                <Text style={styles.requestDesc}>
                  Выберите соседа. Ему засчитается помощь, и вы сможете оставить отзыв.
                </Text>
                <ScrollView style={{ maxHeight: 300 }}>
                  {helperPick.uniqueResponses.map((resp) => (
                    <TouchableOpacity
                      key={resp.helper_id}
                      style={styles.helperOption}
                      disabled={loading}
                      onPress={() => chooseHelper(helperPick, resp.helper_id)}>
                      <View style={styles.avatarSmall}>
                        <Text style={styles.avatarSmallText}>
                          {(resp.helper_name || '?').trim().charAt(0).toUpperCase()}
                        </Text>
                      </View>
                      <Text style={styles.helperOptionText} numberOfLines={1} ellipsizeMode="tail">{resp.helper_name || 'Сосед'}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <TouchableOpacity
                  style={{ marginTop: 10, alignItems: 'center', padding: 8 }}
                  onPress={() => {
                    const id = helperPick.id;
                    setHelperPick(null);
                    completeRequest(id, null);
                  }}>
                  <Text style={styles.linkButtonText}>Помог кто-то другой — просто завершить</Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity
              style={{ marginTop: 8, alignItems: 'center' }}
              onPress={() => setHelperPick(null)}>
              <Text style={{ color: '#999' }}>Отмена</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Профиль другого пользователя */}
      <Modal visible={profileVisible} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '85%' }]}>
            {profileData && (() => {
              const pName = profileData.name || 'Сосед';
              const pRating = Number(profileData.rating || 0);
              const pReviews = Number(profileData.reviews_count || profileReviews.length || 0);
                        const pHelped = Number(profileData.helped ?? profileData.helped_count ?? profileData.times_helped ?? 0);
              const pTrust = trustLevel(pHelped, pRating);
              return (
                <View style={{ alignItems: 'center' }}>
                  <View style={styles.avatarBig}>
                    <Text style={styles.avatarBigText}>{pName.trim().charAt(0).toUpperCase()}</Text>
                  </View>
                  <Text style={[styles.welcome, { marginTop: 10 }]}>{pName}</Text>
                  <View style={[styles.trustBadge, { borderColor: pTrust.color }]}>
                    <Text style={{ color: pTrust.color, fontWeight: 'bold' }}>{pTrust.icon} {pTrust.label}</Text>
                  </View>
                  {profileData.district ? (
                    <Text style={[styles.requestDesc, { marginTop: -6 }]}>📍 {profileData.district}</Text>
                  ) : null}
                  <View style={styles.statsRow}>
                    <View style={styles.statBox}>
                      <Text style={styles.statNumber}>{pHelped}</Text>
                      <Text style={styles.statLabel}>помог(ла)</Text>
                    </View>
                    <View style={styles.statBox}>
                      <Text style={styles.statNumber}>⭐ {pRating.toFixed(1)}</Text>
                      <Text style={styles.statLabel}>{pReviews} отзывов</Text>
                    </View>
                  </View>
                  <Text style={[styles.fieldLabel, { marginTop: 10 }]}>Отзывы</Text>
                </View>
              );
            })()}
            {profileData && (
              <>
                <ScrollView style={{ maxHeight: 260 }}>
                  {profileReviews.length === 0 ? (
                    <Text style={styles.emptyText}>Отзывов пока нет</Text>
                  ) : (
                    profileReviews.map((rv) => (
                      <View key={rv.id} style={styles.requestCard}>
                        <Text>{'⭐'.repeat(rv.rating)}</Text>
                        <Text style={{ color: '#666', marginTop: 4 }}>{rv.from_user_name}</Text>
                        {rv.comment ? <Text style={{ marginTop: 4 }}>{rv.comment}</Text> : null}
                      </View>
                    ))
                  )}
                </ScrollView>
              </>
            )}
            <TouchableOpacity
              style={{ marginTop: 12, alignItems: 'center' }}
              onPress={() => setProfileVisible(false)}>
              <Text style={{ color: '#999' }}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {step === 'myProfile' && (
        <ScrollView style={{ width: '100%' }}>
                    <View style={styles.topRow}>
            <TouchableOpacity style={styles.topBack} onPress={() => setStep('role')}>
              <Text style={styles.backButtonText}>← Назад</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.topBack} onPress={logout}>
              <Text style={{ color: '#999', fontSize: 15 }}>Выйти</Text>
            </TouchableOpacity>
          </View>

          {!myProfile ? (
            <Text style={styles.emptyText}>{loading ? 'Загрузка...' : 'Не удалось загрузить профиль'}</Text>
          ) : (() => {
            const name = myProfile.name || userName || 'Пользователь';
            const rating = Number(myProfile.rating || 0);
            const reviewsCount = Number(myProfile.reviews_count || 0);
                          const helped = Number(myProfile.helped ?? myProfile.helped_count ?? myProfile.times_helped ?? 0);
              const asked = Number(myProfile.received ?? myProfile.requests_count ?? 0);
            const trust = trustLevel(helped, rating);
            const canSetName = myProfile.name_set === false;
            return (
              <View style={{ alignItems: 'center' }}>
                <View style={styles.avatarBig}>
                  <Text style={styles.avatarBigText}>{name.trim().charAt(0).toUpperCase()}</Text>
                </View>
                <Text style={[styles.welcome, { marginTop: 10 }]}>{name}</Text>
                <View style={[styles.trustBadge, { borderColor: trust.color }]}>
                  <Text style={{ color: trust.color, fontWeight: 'bold' }}>{trust.icon} {trust.label}</Text>
                </View>

                <View style={styles.statsRow}>
                  <View style={styles.statBox}>
                    <Text style={styles.statNumber}>{helped}</Text>
                    <Text style={styles.statLabel}>помог(ла)</Text>
                  </View>
                  <View style={styles.statBox}>
                    <Text style={styles.statNumber}>⭐ {rating.toFixed(1)}</Text>
                    <Text style={styles.statLabel}>{reviewsCount} отзывов</Text>
                  </View>
                  <View style={styles.statBox}>
                    <Text style={styles.statNumber}>{asked}</Text>
                    <Text style={styles.statLabel}>получил(а)</Text>
                  </View>
                </View>

                {canSetName && (
                  <View style={{ width: '100%', marginTop: 8 }}>
                    <Text style={styles.fieldLabel}>Ваше имя (можно задать один раз)</Text>
                    <TextInput style={styles.input} value={nameInput} onChangeText={setNameInput} placeholder="Как вас зовут" />
                    <TouchableOpacity
                      style={styles.button}
                      disabled={loading}
                      onPress={() => {
                        const n = nameInput.trim();
                        if (n.length < 2) { Alert.alert('Имя', 'Введите имя'); return; }
                        Alert.alert('Сохранить имя?', `«${n}» — изменить потом будет нельзя.`, [
                          { text: 'Отмена', style: 'cancel' },
                          { text: 'Сохранить', onPress: () => saveProfile({ name: n }) },
                        ]);
                      }}>
                      <Text style={styles.buttonText}>Сохранить имя</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <Text style={[styles.fieldLabel, { marginTop: 16 }]}>Ваш район</Text>
                <View style={styles.districtWrap}>
                  {DISTRICTS.map((d) => {
                    const active = myProfile.district === d;
                    return (
                      <TouchableOpacity
                        key={d}
                        style={[styles.districtChip, active && styles.districtChipActive]}
                        disabled={loading || active}
                        onPress={() => saveProfile({ district: d })}>
                        <Text style={[styles.districtChipText, active && { color: '#fff' }]}>{d}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <Text style={[styles.fieldLabel, { marginTop: 16 }]}>Номер для связи</Text>
                {userPhone ? (
                  <Text style={{ fontSize: 16, marginBottom: 4 }}>📞 {userPhone}</Text>
                ) : (
                  <TouchableOpacity style={styles.linkButton} onPress={() => askPhone(null)}>
                    <Text style={styles.linkButtonText}>📞 Указать номер</Text>
                  </TouchableOpacity>
                )}
                <Text style={styles.hintText}>
                  Номер видят только те, с кем вы договорились о помощи. Сменить номер можно через поддержку.
                </Text>

                
                <TouchableOpacity style={styles.deleteLink} onPress={deleteAccount}>
                  <Text style={styles.deleteLinkText}>Удалить аккаунт</Text>
                </TouchableOpacity>
              </View>
            );
          })()}
        </ScrollView>
      )}

      {step === 'myRequests' && (
        <ScrollView style={{ width: '100%' }}>
          <Text style={styles.question}>Мои запросы</Text>

          {loading && <Text>Загрузка...</Text>}

          {!loading && myRequests.length === 0 && (
            <Text style={styles.emptyText}>У вас пока нет запросов</Text>
          )}

          {myRequests.map((r) => (
            <View key={r.id} style={styles.requestCard}>
              <Text style={styles.requestTitle}>
                {r.category === 'food' ? '🍲' : '👕'} {r.title}
              </Text>
              {r.description ? (
                <Text style={styles.requestDesc}>{r.description}</Text>
              ) : null}
              {renderAddress(r)}

              {r.responses && r.responses.length > 0 ? (
                r.responses
                  .filter((resp, i, arr) => arr.findIndex((x) => String(x.helper_id) === String(resp.helper_id)) === i)
                  .map((resp) => (
                  <View key={resp.id} style={styles.responseItem}>
                    <Text style={styles.responseText}>
                      🧑 <Text onPress={() => openProfile(resp.helper_id)} style={{ textDecorationLine: 'underline' }}>{resp.helper_name}</Text> откликнулся
                    </Text>
                    {resp.helper_phone ? (
                      renderContactButtons(resp.helper_phone, r.title)
                    ) : (
                      <Text style={styles.noResponseText}>Номер не указан</Text>
                    )}
                  </View>
                ))
              ) : (
                <Text style={styles.noResponseText}>
                  Пока никто не откликнулся
                </Text>
              )}
              {r.status === 'completed' ? (
                <Text style={styles.respondedText}>✅ Завершено</Text>
              ) : (
                <TouchableOpacity
                  style={styles.helpButton}
                  onPress={() => finishMyRequest(r)}
                  disabled={loading}>
                  <Text style={styles.helpButtonText}>{r.type === 'offer' ? 'Отдано' : 'Помощь оказана'}</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => setStep('createRequest')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      {step === 'browseRequests' && (
        <ScrollView style={{ width: '100%' }}>
          <Text style={styles.question}>Кто рядом нуждается в помощи?</Text>
          <View style={styles.safetyBox}>
            <Text style={styles.safetyText}>
              🛡 Встречайтесь днём в людных местах. Помощь всегда бесплатна — не переводите деньги.
            </Text>
          </View>
          <View style={{ flexDirection: 'row', marginBottom: 12 }}>
            <TouchableOpacity
              style={[styles.viewModeButton, browseViewMode === 'list' && styles.viewModeButtonActive]}
              onPress={() => setBrowseViewMode('list')}
            >
              <Text style={[styles.viewModeText, browseViewMode === 'list' && styles.viewModeTextActive]}>📋 Список</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.viewModeButton, browseViewMode === 'map' && styles.viewModeButtonActive]}
              onPress={() => {
                if (browseViewMode !== 'map') setBrowseCenter({ lat: userLat, lng: userLng });
                setBrowseViewMode('map');
              }}
            >
              <Text style={[styles.viewModeText, browseViewMode === 'map' && styles.viewModeTextActive]}>🗺️ Карта</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.donateButton}
            onPress={() => openCreateRequest('offer')}
          >
            <Text style={styles.roleButtonText}>🎁 Что я готов отдать сейчас</Text>
          </TouchableOpacity>

          {loading && <Text>Загрузка...</Text>}
          {browseViewMode === 'list' && (
            <>
              {!loading && requests.length === 0 && (
                <Text style={styles.emptyText}>Рядом пока никто не просит о помощи</Text>
              )}

              {requests.map((r) => (
                <View key={r.id} style={styles.requestCard}>
                  <Text style={styles.requestTitle}>
                    {r.category === 'food' ? '🍲' : '👕'} {r.title}
                  </Text>
                  {r.description ? (
                    <Text style={styles.requestDesc}>{r.description}</Text>
                  ) : null}
                  {renderAddress(r)}
                  {renderPartnerBadge(r)}
                  <Text style={styles.requestMeta}>
                    {!r.is_partner && (
                      <Text onPress={() => openProfile(r.user_id)} style={{ textDecorationLine: 'underline' }}>
                        {r.user_name}
                      </Text>
                    )}
                    {!r.is_partner && ' · '}
                    {r.distance_km ? `${Number(r.distance_km).toFixed(1)} км` : ''}
                  </Text>

                  {isMine(r) ? (
                    <Text style={styles.hintText}>Это ваше объявление</Text>
                  ) : respondedIds.includes(r.id) ? (
                    <>
                      <Text style={styles.respondedText}>✓ Вы откликнулись</Text>
                      {contacts[r.id] && (
                        <TouchableOpacity
                          style={[styles.helpButton, { backgroundColor: '#1E88E5' }]}
                          onPress={() => setContact(contacts[r.id])}>
                          <Text style={styles.helpButtonText}>Связаться</Text>
                        </TouchableOpacity>
                      )}
                      <Text style={styles.hintText}>
                        Когда поможете, сосед сам отметит вас в приложении, и вам засчитается помощь.
                      </Text>
                    </>
                  ) : (
                    <>
                      <TouchableOpacity
                        style={styles.helpButton}
                        onPress={() => respondToRequest(r.id, r.title, r.user_id)}
                        disabled={loading}>
                        <Text style={styles.helpButtonText}>Помочь</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ marginTop: 6, alignItems: 'center' }}
                        onPress={() => confirmReport(r.id)}
                      >
                        <Text style={{ color: '#999', fontSize: 12 }}>⚠️ Пожаловаться</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              ))}
            </>
          )}
          {browseViewMode === 'map' && (
            <>
              <View style={{ flexDirection: 'row', marginBottom: 10 }}>
                <TouchableOpacity
                  style={[styles.viewModeButton, mapCategoryFilter === 'all' && styles.viewModeButtonActive]}
                  onPress={() => setMapCategoryFilter('all')}>
                  <Text style={[styles.viewModeText, mapCategoryFilter === 'all' && styles.viewModeTextActive]}>Все</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.viewModeButton, mapCategoryFilter === 'food' && styles.viewModeButtonActive]}
                  onPress={() => setMapCategoryFilter('food')}>
                  <Text style={[styles.viewModeText, mapCategoryFilter === 'food' && styles.viewModeTextActive]}>🍲 Еда</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.viewModeButton, mapCategoryFilter === 'clothing' && styles.viewModeButtonActive]}
                  onPress={() => setMapCategoryFilter('clothing')}>
                  <Text style={[styles.viewModeText, mapCategoryFilter === 'clothing' && styles.viewModeTextActive]}>👕 Одежда</Text>
                </TouchableOpacity>
              </View>
              <View style={{ height: 400, width: '100%', marginBottom: 16 }}>
                <WebView
                  ref={browseMapRef}
                  style={{ flex: 1 }}
                  source={browseSource}
                  onLoadEnd={pushPinsToMap}
                />
                <TouchableOpacity style={styles.locateButton} onPress={browseGoToMe}>
                  <Text style={styles.locateButtonText}>➤</Text>
                </TouchableOpacity>
              </View>
                            <TouchableOpacity style={[styles.mapButton, { marginTop: -6, marginBottom: 12 }]} onPress={() => setMapFull(true)}>
                <Text style={styles.mapButtonText}>⛶ Карта на весь экран</Text>
              </TouchableOpacity>
            </>
          )}

          <TouchableOpacity
            style={styles.backButton}
            onPress={() => setStep('role')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      )}
      {step === 'partner' && (
        <ScrollView style={{ width: '100%' }}>
          <Text style={styles.question}>Партнёрство для кафе и ресторанов</Text>

          <View style={styles.partnerInfoBox}>
            <Text style={styles.partnerInfoTitle}>Что получает партнёр</Text>
            <Text style={styles.partnerInfoText}>⭐ Отметка «Партнёр Рядом» на ваших объявлениях</Text>
            <Text style={styles.partnerInfoText}>📍 Страница заведения с адресом и маршрутом</Text>
            <Text style={styles.partnerInfoText}>⬆️ Ваши объявления о раздаче еды — выше в списке</Text>
            <Text style={styles.partnerInfoText}>📣 Упоминание в наших Instagram и TikTok</Text>
            <Text style={[styles.partnerInfoText, { marginTop: 10, fontWeight: 'bold' }]}>
              Первый месяц — бесплатно, далее {PARTNER_PRICE} в месяц
            </Text>
          </View>

          {loading && <Text>Загрузка...</Text>}

          {!loading && partnerStatus === 'pending' && (
            <View style={styles.requestCard}>
              <Text style={styles.requestTitle}>⏳ Заявка на проверке</Text>
              <Text style={styles.requestDesc}>
                {venueName} · {venueAddress}
              </Text>
              <Text style={styles.requestMeta}>Мы подключим вас в течение дня.</Text>
            </View>
          )}

          {!loading && partnerStatus === 'active' && partnerInfo && (
            <View style={styles.requestCard}>
              <Text style={styles.requestTitle}>⭐ Вы партнёр Рядом</Text>
              <Text style={styles.requestDesc}>{partnerInfo.venue_name}</Text>
              <Text style={styles.requestMeta}>
                Действует до {new Date(partnerInfo.paid_until).toLocaleDateString('ru-RU')}
              </Text>
              <TouchableOpacity
                style={[styles.button, { marginTop: 12 }]}
                onPress={() => openCreateRequest('offer')}>
                <Text style={styles.buttonText}>🍲 Раздать еду сейчас</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.helpButton, { backgroundColor: '#888' }]} onPress={payPartner}>
                <Text style={styles.helpButtonText}>Продлить — оплатить через Kaspi</Text>
              </TouchableOpacity>
            </View>
          )}

          {!loading && partnerStatus === 'expired' && partnerInfo && (
            <View style={styles.requestCard}>
              <Text style={styles.requestTitle}>Срок партнёрства истёк</Text>
              <Text style={styles.requestDesc}>
                Оплатите {PARTNER_PRICE}, чтобы вернуть отметку «Партнёр Рядом» и поднятие объявлений.
              </Text>
              <TouchableOpacity style={styles.helpButton} onPress={payPartner}>
                <Text style={styles.helpButtonText}>Оплатить через Kaspi</Text>
              </TouchableOpacity>
            </View>
          )}

          {!loading && (partnerStatus === 'none' || partnerStatus === 'rejected') && (
            <>
              {partnerStatus === 'rejected' && (
                <Text style={styles.noResponseText}>
                  Предыдущая заявка не одобрена. Проверьте данные и отправьте снова.
                </Text>
              )}
              <TextInput
                style={styles.input}
                placeholder="Название заведения"
                value={venueName}
                onChangeText={setVenueName}
              />
              <TextInput
                style={styles.input}
                placeholder="Адрес"
                value={venueAddress}
                onChangeText={setVenueAddress}
              />
              <TextInput
                style={styles.input}
                placeholder="Часы работы (например, 10:00–22:00)"
                value={venueHours}
                onChangeText={setVenueHours}
              />
              <TextInput
                style={styles.input}
                placeholder="Телефон заведения"
                value={venuePhone}
                onChangeText={setVenuePhone}
                keyboardType="phone-pad"
              />
              <TouchableOpacity style={styles.mapButton} onPress={openPicker}>
                <Text style={styles.mapButtonText}>📍 Отметить заведение на карте</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.button, { marginTop: 14 }]}
                onPress={applyPartner}
                disabled={loading}>
                <Text style={styles.buttonText}>Отправить заявку</Text>
              </TouchableOpacity>
            </>
          )}

          <TouchableOpacity style={styles.backButton} onPress={() => setStep('role')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      )}

      <Modal visible={venueVisible} animationType="slide" transparent={true}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            {venueData && (
              <>
                <Text style={styles.partnerBadgeText}>⭐ Партнёр Рядом</Text>
                <Text style={[styles.welcome, { textAlign: 'left', marginTop: 8 }]}>{venueData.venue_name}</Text>
                <Text style={styles.requestDesc}>📍 {venueData.address}</Text>
                {venueData.hours ? <Text style={styles.requestDesc}>🕒 {venueData.hours}</Text> : null}
                {venueData.phone ? (
                  <Text
                    style={[styles.requestDesc, { textDecorationLine: 'underline' }]}
                    onPress={() => Linking.openURL(`tel:${venueData.phone.replace(/[^+\d]/g, '')}`)}>
                    📞 {venueData.phone}
                  </Text>
                ) : null}
                <TouchableOpacity style={styles.helpButton} onPress={() => openDirections(venueData)}>
                  <Text style={styles.helpButtonText}>Как добраться</Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity
              style={{ marginTop: 12, alignItems: 'center' }}
              onPress={() => setVenueVisible(false)}>
              <Text style={{ color: '#999' }}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {step === 'browseOffers' && (
        <ScrollView style={{ width: '100%' }}>
          <Text style={styles.question}>
            {cafesOnly ? '🍽 Кафе рядом раздают еду' : 'Что предлагают рядом'}
          </Text>
          <View style={styles.safetyBox}>
            <Text style={styles.safetyText}>
              🛡 Встречайтесь днём в людных местах. Помощь всегда бесплатна — не переводите деньги.
            </Text>
          </View>
          {loading && <Text>Загрузка...</Text>}
          {!loading && offers.filter((o) => !cafesOnly || o.is_partner).length === 0 && (
            <Text style={styles.emptyText}>
              {cafesOnly ? 'Сейчас кафе рядом ничего не раздают. Загляните позже!' : 'Пока никто ничего не предлагает'}
            </Text>
          )}

          {offers.filter((o) => !cafesOnly || o.is_partner).map((o) => (
            <View key={o.id} style={styles.requestCard}>
              <Text style={styles.requestTitle}>
                {o.category === 'food' ? '🍲' : '👕'} {o.title}
              </Text>
              {o.description ? (
                <Text style={styles.requestDesc}>{o.description}</Text>
              ) : null}
              {renderAddress(o)}
              {renderPartnerBadge(o)}
              <Text style={styles.requestMeta}>
                {!o.is_partner && (
                  <Text onPress={() => openProfile(o.user_id)} style={{ textDecorationLine: 'underline' }}>
                    {o.user_name}
                  </Text>
                )}
                {!o.is_partner && ' · '}
                {o.distance_km ? `${Number(o.distance_km).toFixed(1)} км` : ''}
              </Text>

              {isMine(o) ? (
                <Text style={styles.hintText}>Это ваше объявление</Text>
              ) : respondedIds.includes(o.id) ? (
                <>
                  <Text style={styles.respondedText}>✓ Вы откликнулись</Text>
                  {contacts[o.id] && (
                    <TouchableOpacity
                      style={[styles.helpButton, { backgroundColor: '#1E88E5' }]}
                      onPress={() => setContact(contacts[o.id])}>
                      <Text style={styles.helpButtonText}>Связаться</Text>
                    </TouchableOpacity>
                  )}
                  {!o.is_partner && (
                    <TouchableOpacity
                      style={styles.helpButton}
                      onPress={() => openReview(o.id, o.user_id)}>
                      <Text style={styles.helpButtonText}>Я получил(а) — оценить</Text>
                    </TouchableOpacity>
                  )}
                </>
              ) : (
                <>
                  <TouchableOpacity
                    style={styles.helpButton}
                    onPress={() => respondToRequest(o.id, o.title, o.user_id)}
                    disabled={loading}>
                    <Text style={styles.helpButtonText}>Взять</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={{ marginTop: 6, alignItems: 'center' }}
                    onPress={() => confirmReport(o.id)}>
                    <Text style={{ color: '#999', fontSize: 12 }}>⚠️ Пожаловаться</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          ))}

          <TouchableOpacity
            style={styles.backButton}
            onPress={() => setStep('neederChoice')}>
            <Text style={styles.backButtonText}>← Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cafesButton: {
    borderColor: '#F2C94C',
    backgroundColor: '#FFFBEA',
  },
  partnerBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFF3CD',
    borderRadius: 12,
    paddingVertical: 4,
    paddingHorizontal: 10,
    marginBottom: 6,
  },
  partnerBadgeText: {
    color: '#8A6D00',
    fontSize: 13,
    fontWeight: '700',
  },
  partnerInfoBox: {
    width: '100%',
    backgroundColor: '#E8F5E9',
    borderRadius: 10,
    padding: 14,
    marginBottom: 16,
  },
  partnerInfoTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#2E7D32',
    marginBottom: 8,
  },
  partnerInfoText: {
    fontSize: 14,
    color: '#333',
    marginBottom: 4,
  },
  safetyBox: {
    width: '100%',
    backgroundColor: '#FFF8E1',
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  safetyText: {
    fontSize: 13,
    color: '#6D4C00',
    lineHeight: 18,
  },
  googleButton: {
    width: '100%',
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 16,
    alignItems: 'center',
    marginBottom: 12,
  },
  googleButtonText: {
    color: '#333',
    fontSize: 16,
    fontWeight: 'bold',
  },
  appleButton: {
    width: '100%',
    height: 52,
    marginBottom: 12,
  },
  expiryHint: {
    fontSize: 13,
    color: '#888',
    marginBottom: 10,
    fontStyle: 'italic',
  },
  fieldHint: {
    fontSize: 12,
    color: '#888',
    marginBottom: 6,
  },
  addressText: {
    fontSize: 13,
    color: '#2E7D32',
    marginBottom: 6,
  },
  donateButton: {
    marginTop: 24,
    padding: 12,
    alignItems: 'center',
  },
  viewModeButton: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#f0f0f0',
    alignItems: 'center',
    marginHorizontal: 4,
  },
  viewModeButtonActive: {
    backgroundColor: '#2E7D32',
  },
  viewModeText: {
    fontSize: 14,
    color: '#666',
    fontWeight: '500',
  },
  viewModeTextActive: {
    color: '#fff',
    fontWeight: '700',
  },
  donateButtonText: {
    color: '#B8860B',
    fontWeight: '600',
    fontSize: 15,
  },
  mapButton: {
    backgroundColor: '#eee',
    padding: 12,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 10,
  },
  mapButtonText: {
    color: '#333',
    fontWeight: '600',
  },
  mapHint: {
    paddingTop: 54,
    paddingHorizontal: 16,
    paddingBottom: 10,
    fontSize: 14,
    color: '#555',
    backgroundColor: '#fff',
  },
  locateButton: {
    position: 'absolute',
    right: 14,
    bottom: 18,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  locateButtonText: {
    fontSize: 22,
    color: '#1E88E5',
  },
  contactRow: {
    flexDirection: 'row',
    marginTop: 10,
    gap: 8,
  },
  whatsappButton: {
    flex: 1,
    backgroundColor: '#25D366',
    borderRadius: 6,
    padding: 10,
    alignItems: 'center',
  },
  callButton: {
    flex: 1,
    backgroundColor: '#1E88E5',
    borderRadius: 6,
    padding: 10,
    alignItems: 'center',
  },
  contactButtonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 20,
  },
  container: {
    flex: 1,
    backgroundColor: '#fff',
    alignItems: 'center',
    paddingTop: 60,
    padding: 20,
  },
  title: {
    fontSize: 36,
    fontWeight: 'bold',
    color: '#2E7D32',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    color: '#666',
    marginBottom: 30,
  },
  welcome: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#2E7D32',
    marginBottom: 8,
    textAlign: 'center',
  },
  question: {
    fontSize: 16,
    color: '#666',
    marginBottom: 20,
  },
  input: {
    width: '100%',
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 14,
    fontSize: 16,
    marginBottom: 16,
  },
  button: {
    width: '100%',
    backgroundColor: '#2E7D32',
    borderRadius: 8,
    padding: 16,
    alignItems: 'center',
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: 'bold',
  },
    backButton: {
    display: 'none',
    marginTop: 16,
    marginTop: 16,
    padding: 12,
    alignItems: 'center',
  },
  backButtonText: {
    color: '#2E7D32',
    fontSize: 15,
  },
  roleButton: {
    width: '100%',
    borderWidth: 2,
    borderColor: '#ddd',
    borderRadius: 12,
    padding: 20,
    marginBottom: 16,
    alignItems: 'center',
  },
  roleButtonText: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#333',
    marginBottom: 4,
  },
  roleButtonSubtext: {
    fontSize: 14,
    color: '#888',
  },
  categoryRow: {
    flexDirection: 'row',
    marginBottom: 16,
    gap: 10,
  },
  categoryButton: {
    flex: 1,
    borderWidth: 2,
    borderColor: '#ddd',
    borderRadius: 8,
    padding: 12,
    alignItems: 'center',
  },
  categoryButtonSelected: {
    borderColor: '#2E7D32',
    backgroundColor: '#E8F5E9',
  },
  categoryButtonText: {
    fontSize: 15,
    fontWeight: '600',
  },
  requestCard: {
    borderWidth: 1,
    borderColor: '#eee',
    borderRadius: 10,
    padding: 14,
    marginBottom: 12,
    backgroundColor: '#fafafa',
  },
  requestTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  requestDesc: {
    fontSize: 14,
    color: '#555',
    marginBottom: 6,
  },
  requestMeta: {
    fontSize: 12,
    color: '#999',
  },
  emptyText: {
    color: '#999',
    fontStyle: 'italic',
    marginBottom: 20,
  },
  helpButton: {
    marginTop: 10,
    backgroundColor: '#2E7D32',
    borderRadius: 6,
    padding: 10,
    alignItems: 'center',
  },
  helpButtonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  logoutButton: {
    marginTop: 24,
    backgroundColor: '#999',
    borderRadius: 6,
    padding: 12,
    alignItems: 'center',
  },
  logoutButtonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  deleteButton: {
    marginTop: 10,
    backgroundColor: '#D32F2F',
    borderRadius: 6,
    padding: 12,
    alignItems: 'center',
    marginBottom: 20,
  },
  deleteButtonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  respondedText: {
    marginTop: 10,
    color: '#2E7D32',
    fontWeight: 'bold',
    fontSize: 13,
  },
  profileChip: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E8F5E9',
    borderRadius: 20,
    paddingVertical: 6,
    paddingHorizontal: 10,
    marginBottom: 12,
  },
  profileChipText: { color: '#2E7D32', fontWeight: '600', marginLeft: 6 },
  avatarSmall: {
    width: 28, height: 28, borderRadius: 14, backgroundColor: '#2E7D32',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarSmallText: { color: '#fff', fontWeight: 'bold' },
  avatarBig: {
    width: 88, height: 88, borderRadius: 44, backgroundColor: '#2E7D32',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarBigText: { color: '#fff', fontSize: 40, fontWeight: 'bold' },
  trustBadge: { borderWidth: 1.5, borderRadius: 16, paddingVertical: 4, paddingHorizontal: 12, marginBottom: 16 },
  statsRow: { flexDirection: 'row', width: '100%', justifyContent: 'space-between', marginBottom: 8 },
  statBox: { flex: 1, backgroundColor: '#F5F5F5', borderRadius: 10, padding: 12, marginHorizontal: 4, alignItems: 'center' },
  statNumber: { fontSize: 18, fontWeight: 'bold', color: '#333' },
  statLabel: { fontSize: 12, color: '#777', marginTop: 2 },
  fieldLabel: { alignSelf: 'flex-start', fontSize: 14, color: '#555', fontWeight: '600', marginBottom: 8 },
  districtWrap: { flexDirection: 'row', flexWrap: 'wrap', width: '100%' },
  districtChip: { borderWidth: 1, borderColor: '#ccc', borderRadius: 16, paddingVertical: 6, paddingHorizontal: 12, margin: 4 },
  districtChipActive: { backgroundColor: '#2E7D32', borderColor: '#2E7D32' },
  districtChipText: { color: '#333' },
  hintText: { fontSize: 12, color: '#999', textAlign: 'center', marginTop: 4 },
  helperOption: {
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#ddd',
    borderRadius: 10, padding: 12, marginBottom: 8,
  },
  helperOptionText: { flex: 1, marginLeft: 10, fontSize: 16, color: '#333', fontWeight: '600' },
  topBack: { alignSelf: 'flex-start', paddingVertical: 8, marginBottom: 8 },
    topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%' },
  closeMapButton: {
    position: 'absolute', top: 54, right: 16, backgroundColor: '#fff', borderRadius: 20,
    paddingVertical: 10, paddingHorizontal: 16, elevation: 4, shadowColor: '#000',
    shadowOpacity: 0.25, shadowRadius: 4, shadowOffset: { width: 0, height: 2 },
  },
  closeMapText: { fontSize: 15, fontWeight: '600', color: '#333' },
  deleteLink: { marginTop: 20, padding: 10, alignItems: 'center' },
  deleteLinkText: { color: '#C62828', fontSize: 14, textDecorationLine: 'underline' },
  linkButton: {
    marginTop: 12,
    padding: 10,
    alignItems: 'center',
  },
  linkButtonText: {
    color: '#2E7D32',
    fontSize: 15,
    fontWeight: '600',
  },
  responseItem: {
    backgroundColor: '#E8F5E9',
    borderRadius: 6,
    padding: 8,
    marginTop: 6,
  },
  responseText: {
    fontSize: 13,
    color: '#2E7D32',
    fontWeight: '600',
  },
  noResponseText: {
    fontSize: 13,
    color: '#999',
    fontStyle: 'italic',
    marginTop: 6,
  },
});