for (const canvas of document.querySelectorAll("canvas[data-chart]")) {
  if (typeof Chart === "undefined") {
    throw new Error("The Chart.js asset failed to load.");
  }
  const config = JSON.parse(canvas.dataset.chart);
  if (canvas.id === "incident-causes-chart") {
    const fullLabels = config.data.labels;
    config.options.scales.y.ticks.callback = function (value) {
      const label = String(this.getLabelForValue(value));
      return label.length > 24 ? `${label.slice(0, 21)}…` : label;
    };
    config.options.plugins.tooltip = {
      callbacks: {
        title(items) {
          return fullLabels[items[0].dataIndex] || "";
        },
      },
    };
  }
  new Chart(canvas, config);
}
