import React, { useState } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { format, addMinutes, addHours, isSameDay } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { Button } from './Button';
import { Chip } from './Chip';
import { colors, radii, spacing, typography } from '../../theme/tokens';

const TIME_ZONE = 'Asia/Kolkata';

export interface DateTimePickerModalProps {
  visible: boolean;
  onClose: () => void;
  value: Date;
  onChange: (date: Date) => void;
  title?: string;
  /** When set, Confirm rejects a time earlier than this instant. */
  minimumDate?: Date;
}

function isBeforeMinute(date: Date, minimum: Date) {
  const selected = new Date(date);
  selected.setSeconds(0, 0);
  const floor = new Date(minimum);
  floor.setSeconds(0, 0);
  return selected.getTime() < floor.getTime();
}

export const DateTimePickerModal: React.FC<DateTimePickerModalProps> = ({
  visible,
  onClose,
  value,
  onChange,
  title = 'When are you leaving?',
  minimumDate,
}) => {
  const [selectedDate, setSelectedDate] = useState<Date>(value);
  const [error, setError] = useState<string | null>(null);
  const { height: windowHeight } = useWindowDimensions();

  React.useEffect(() => {
    if (visible) {
      setSelectedDate(value);
      setError(null);
    }
  }, [visible, value]);

  const selectDate = (next: Date) => {
    setSelectedDate(next);
    if (minimumDate && isBeforeMinute(next, minimumDate)) {
      setError('Choose a departure time that has not already passed.');
    } else {
      setError(null);
    }
  };

  const applyDate = (next: Date) => {
    if (minimumDate && isBeforeMinute(next, minimumDate)) {
      const clamped = new Date();
      clamped.setSeconds(0, 0);
      selectDate(clamped);
      return;
    }
    selectDate(next);
  };

  // Quick preset helper
  const handlePreset = (minutesFromNow: number) => {
    applyDate(addMinutes(new Date(), minutesFromNow));
  };

  const handleConfirm = () => {
    if (minimumDate && isBeforeMinute(selectedDate, minimumDate)) {
      setError('Choose a departure time that has not already passed.');
      return;
    }
    setError(null);
    onChange(selectedDate);
    onClose();
  };

  // Day options: Today, Tomorrow, Day after
  const now = new Date();
  const dayOptions = [
    { label: 'Today', date: now },
    { label: 'Tomorrow', date: addHours(now, 24) },
    { label: format(addHours(now, 48), 'EEE, d MMM'), date: addHours(now, 48) },
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          <ScrollView
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.modalContent}
          >
            <Text style={styles.title}>{title}</Text>

            {/* Quick presets */}
            <Text style={styles.sectionTitle}>Quick options</Text>
            <View style={styles.chipsRow}>
              <Chip label="Leave in 15 min" onPress={() => handlePreset(15)} />
              <Chip label="Leave in 30 min" onPress={() => handlePreset(30)} />
              <Chip label="Leave in 1 hour" onPress={() => handlePreset(60)} />
            </View>

            {/* Day selection */}
            <Text style={styles.sectionTitle}>Day</Text>
            <View style={styles.chipsRow}>
              {dayOptions.map((opt, idx) => {
                const isSelected = isSameDay(selectedDate, opt.date);
                return (
                  <Chip
                    key={idx}
                    label={opt.label}
                    selected={isSelected}
                    onPress={() => {
                      const updated = new Date(opt.date);
                      updated.setHours(selectedDate.getHours(), selectedDate.getMinutes(), 0, 0);
                      selectDate(updated);
                    }}
                  />
                );
              })}
            </View>

            {/* Time display & adjustments */}
            <Text style={styles.sectionTitle}>Selected Time</Text>
            <View style={styles.timeDisplayCard}>
              <Text style={styles.timeText}>
                {format(toZonedTime(selectedDate, TIME_ZONE), 'EEEE, d MMM · h:mm a')}
              </Text>
            </View>

            <View style={styles.timePickerRow}>
              <View style={styles.timePickerColumn}>
                <Text style={styles.pickerLabel}>Hour</Text>
                <ScrollView
                  style={[styles.timeOptions, { maxHeight: Math.min(150, windowHeight * 0.2) }]}
                  contentContainerStyle={styles.timeOptionsContent}
                  showsVerticalScrollIndicator={false}
                >
                  {Array.from({ length: 24 }, (_, hour) => (
                    <TouchableOpacity
                      key={hour}
                      accessibilityRole="button"
                      accessibilityState={{ selected: selectedDate.getHours() === hour }}
                      onPress={() => {
                        const next = new Date(selectedDate);
                        next.setHours(hour, selectedDate.getMinutes(), 0, 0);
                        selectDate(next);
                      }}
                      style={[
                        styles.timeOption,
                        selectedDate.getHours() === hour && styles.selectedTimeOption,
                      ]}
                    >
                      <Text
                        style={[
                          styles.timeOptionText,
                          selectedDate.getHours() === hour && styles.selectedTimeOptionText,
                        ]}
                      >
                        {String(hour).padStart(2, '0')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
              <View style={styles.timePickerColumn}>
                <Text style={styles.pickerLabel}>Minute</Text>
                <ScrollView
                  style={[styles.timeOptions, { maxHeight: Math.min(150, windowHeight * 0.2) }]}
                  contentContainerStyle={styles.timeOptionsContent}
                  showsVerticalScrollIndicator={false}
                >
                  {Array.from({ length: 60 }, (_, minute) => (
                    <TouchableOpacity
                      key={minute}
                      accessibilityRole="button"
                      accessibilityState={{ selected: selectedDate.getMinutes() === minute }}
                      onPress={() => {
                        const next = new Date(selectedDate);
                        next.setMinutes(minute, 0, 0);
                        selectDate(next);
                      }}
                      style={[
                        styles.timeOption,
                        selectedDate.getMinutes() === minute && styles.selectedTimeOption,
                      ]}
                    >
                      <Text
                        style={[
                          styles.timeOptionText,
                          selectedDate.getMinutes() === minute && styles.selectedTimeOptionText,
                        ]}
                      >
                        {String(minute).padStart(2, '0')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            </View>

            {/* Adjustment buttons */}
            <View style={styles.adjustRow}>
              <TouchableOpacity
                onPress={() => applyDate(addMinutes(selectedDate, -15))}
                style={styles.adjustButton}
              >
                <Text style={styles.adjustText}>- 15 min</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => applyDate(addMinutes(selectedDate, 15))}
                style={styles.adjustButton}
              >
                <Text style={styles.adjustText}>+ 15 min</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => applyDate(addHours(selectedDate, 1))}
                style={styles.adjustButton}
              >
                <Text style={styles.adjustText}>+ 1 hr</Text>
              </TouchableOpacity>
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            {/* Footer Actions */}
            <View style={styles.footer}>
              <Button
                title="Cancel"
                variant="secondary"
                onPress={onClose}
                style={styles.footerBtn}
              />
              <Button
                title="Confirm"
                variant="primary"
                onPress={handleConfirm}
                style={styles.footerBtn}
              />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  container: {
    backgroundColor: colors.white,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    maxHeight: '95%',
    overflow: 'hidden',
  },
  modalContent: {
    padding: spacing.xl,
  },
  title: {
    ...typography.title,
    color: colors.textPrimary,
    marginBottom: spacing.lg,
  },
  sectionTitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  timeDisplayCard: {
    backgroundColor: colors.surface,
    padding: spacing.md,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    marginVertical: spacing.xs,
  },
  timeText: {
    ...typography.heading,
    ...typography.tabular,
    color: colors.textPrimary,
  },
  timePickerRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  timePickerColumn: {
    flex: 1,
  },
  pickerLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
    marginBottom: spacing.xs,
  },
  timeOptions: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
  },
  timeOptionsContent: {
    padding: spacing.xs,
  },
  timeOption: {
    minHeight: 34,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: radii.sm,
  },
  selectedTimeOption: {
    backgroundColor: colors.primaryAction,
  },
  timeOptionText: {
    ...typography.body,
    ...typography.tabular,
    color: colors.textPrimary,
  },
  selectedTimeOptionText: {
    color: colors.white,
    fontWeight: '700',
  },
  adjustRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing.sm,
  },
  adjustButton: {
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    flex: 1,
    marginHorizontal: 4,
    alignItems: 'center',
  },
  adjustText: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  errorText: {
    ...typography.captionRegular,
    color: colors.error,
    marginTop: spacing.md,
  },
  footer: {
    flexDirection: 'row',
    marginTop: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  footerBtn: {
    flex: 1,
    marginHorizontal: spacing.xs,
  },
});
