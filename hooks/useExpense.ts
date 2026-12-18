"use client";

import { useDemoMode } from "@/components/auth/DevelopmentDemo";
import { useDemoExpenses } from "@/components/auth/DemoExpenses";
import {
  useOptionalExpenseContext,
  type ExpenseContextType,
} from "@/context/ExpenseContext";

export function useExpense(): ExpenseContextType {
  const demo = useDemoMode();
  const demoExpenses = useDemoExpenses();
  const expenseContext = useOptionalExpenseContext();

  if (demo && demoExpenses) {
    return demoExpenses;
  }
  if (expenseContext) {
    return expenseContext;
  }
  throw new Error("useExpenseContext must be used within <ExpenseProvider />");
}
