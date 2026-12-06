import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, ActivityIndicator, Keyboard } from 'react-native';
import { Search, MapPin, Plane, Train, X } from 'lucide-react-native';
import { TextField, Card, ListRow } from '../../components/ui';
import { mapsService, LocationItem } from './mapsService';
import { colors, spacing, typography } from '../../theme/tokens';

export interface LocationPickerProps {
  onSelect: (location: LocationItem) => void;
  onClear?: () => void;
  selectedLocation?: LocationItem | null;
  placeholder?: string;
  label?: string;
}

function hasCoordinates(location: LocationItem | null): location is LocationItem {
  return (
    !!location &&
    Number.isFinite(location.latitude) &&
    Number.isFinite(location.longitude) &&
    Math.abs(location.latitude) <= 90 &&
    Math.abs(location.longitude) <= 180
  );
}

export const LocationPicker: React.FC<LocationPickerProps> = ({
  onSelect,
  onClear,
  selectedLocation,
  placeholder = 'Search destination or transit hub',
  label = 'Destination',
}) => {
  const committedRef = useRef(selectedLocation?.name ?? '');
  const suspendSearchRef = useRef(false);
  const requestRef = useRef(0);
  const [query, setQuery] = useState(selectedLocation?.name || '');
  const [committedName, setCommittedName] = useState(selectedLocation?.name ?? '');
  const [predictions, setPredictions] = useState<
    { placeId: string; description: string; mainText: string; secondaryText: string }[]
  >([]);
  const [curatedLocations, setCuratedLocations] = useState<LocationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    mapsService.fetchCuratedLocations().then((locs) => {
      if (!cancelled) setCuratedLocations(locs.filter((l) => !l.isCampus));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const name = selectedLocation?.name?.trim() ?? '';
    if (!name || !hasCoordinates(selectedLocation ?? null)) return;
    if (committedRef.current === name) return;
    committedRef.current = name;
    setCommittedName(name);
    setQuery(name);
    setPredictions([]);
    setLookupError(null);
  }, [selectedLocation]);

  useEffect(() => {
    const trimmed = query.trim();
    if (suspendSearchRef.current || trimmed.length < 2 || trimmed === committedRef.current.trim()) {
      setPredictions([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      const results = await mapsService.searchPlaces(trimmed);
      if (!cancelled && !suspendSearchRef.current && committedRef.current.trim() !== trimmed) {
        setPredictions(results);
      }
      if (!cancelled) setLoading(false);
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const commit = (location: LocationItem) => {
    committedRef.current = location.name;
    setCommittedName(location.name);
    setQuery(location.name);
    setPredictions([]);
    setLookupError(null);
    Keyboard.dismiss();
    onSelect(location);
  };

  const handleChangeText = (text: string) => {
    requestRef.current += 1;
    suspendSearchRef.current = false;
    setQuery(text);
    setLookupError(null);
    if (committedRef.current && text !== committedRef.current) {
      committedRef.current = '';
      setCommittedName('');
      setPredictions([]);
      onClear?.();
    }
  };

  const handleClear = () => {
    requestRef.current += 1;
    suspendSearchRef.current = false;
    committedRef.current = '';
    setCommittedName('');
    setQuery('');
    setPredictions([]);
    setLookupError(null);
    onClear?.();
  };

  const handleSelectPrediction = async (prediction: {
    placeId: string;
    description: string;
    mainText: string;
    secondaryText: string;
  }) => {
    const request = ++requestRef.current;
    suspendSearchRef.current = true;
    setPredictions([]);
    setLoading(true);
    setLookupError(null);
    setQuery(prediction.mainText || prediction.description);

    const details = await mapsService.getPlaceDetails(prediction.placeId);
    if (request !== requestRef.current) return;

    suspendSearchRef.current = false;
    setLoading(false);

    if (hasCoordinates(details)) {
      commit(details);
      return;
    }

    setLookupError('Could not load that place. Try another result.');
  };

  const renderIconForType = (type?: string) => {
    switch (type) {
      case 'airport':
        return <Plane size={18} color={colors.textSecondary} />;
      case 'metro':
      case 'railway':
        return <Train size={18} color={colors.textSecondary} />;
      default:
        return <MapPin size={18} color={colors.textSecondary} />;
    }
  };

  const isCommitted = committedName.length > 0 && query === committedName;
  const showCurated = !query.trim() && curatedLocations.length > 0 && predictions.length === 0;

  return (
    <View style={styles.container}>
      <TextField
        label={label}
        placeholder={placeholder}
        value={query}
        onChangeText={handleChangeText}
        autoCorrect={false}
        autoCapitalize="words"
        leadingIcon={
          isCommitted ? (
            <MapPin size={18} color={colors.info} />
          ) : (
            <Search size={18} color={colors.textSecondary} />
          )
        }
        trailingIcon={
          loading ? (
            <ActivityIndicator size="small" color={colors.textPrimary} />
          ) : query ? (
            <X size={16} color={colors.textSecondary} />
          ) : undefined
        }
        onTrailingIconPress={query && !loading ? handleClear : undefined}
        trailingAccessibilityLabel={query && !loading ? 'Clear destination' : undefined}
        error={lookupError || undefined}
        helperText={isCommitted ? 'Destination selected' : undefined}
      />

      {predictions.length > 0 ? (
        <Card variant="outlined" style={styles.resultsCard}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            style={styles.resultsScroll}
          >
            {predictions.map((p) => (
              <ListRow
                key={p.placeId}
                title={p.mainText}
                subtitle={p.secondaryText}
                leading={<MapPin size={18} color={colors.textSecondary} />}
                onPress={() => handleSelectPrediction(p)}
              />
            ))}
          </ScrollView>
        </Card>
      ) : null}

      {showCurated ? (
        <View style={styles.curatedSection}>
          <Text style={styles.sectionTitle}>Curated Campus Transit Hubs</Text>
          <Card variant="outlined" style={styles.resultsCard}>
            {curatedLocations.slice(0, 6).map((loc) => (
              <ListRow
                key={loc.id || loc.name}
                title={loc.name}
                subtitle={loc.type?.toUpperCase()}
                leading={renderIconForType(loc.type)}
                onPress={() => commit(loc)}
              />
            ))}
          </Card>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  resultsCard: {
    padding: 0,
    overflow: 'hidden',
    marginTop: -spacing.sm,
    marginBottom: spacing.md,
  },
  resultsScroll: {
    maxHeight: 240,
  },
  curatedSection: {
    marginTop: spacing.sm,
  },
  sectionTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
    textTransform: 'uppercase',
    marginBottom: spacing.xs,
    marginLeft: 2,
  },
});
